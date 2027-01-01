import { readFile } from 'node:fs/promises';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Download, type Page, type Request } from 'playwright-core';
import type { BrowserOptions, Rect, WindowBounds } from '../types.js';
import { fitInto } from '../core/area.js';
import { AbortError, CheckError, delay, messageOf } from '../core/errors.js';
import { globToRegExp, plainText, shownUrl } from '../core/urls.js';
import { canPoint, float } from '../platform/desktop.js';
import { OS } from '../platform/os.js';
import { mergeChromeArgs, usualArgs } from './chrome-args.js';
import { PlaywrightSurface } from './playwright-surface.js';
import { linuxBrowserArgs, SANDBOX_HINTS } from './linux-browser.js';
import type { AppStart, Mask, Surface } from './surface.js';

const MOBILE = { width: 390, height: 844 };
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
/** Chrome のウィンドウは、これより狭くできない */
const MIN_WINDOW_WIDTH = 500;
/** ダウンロードのために開いた空のタブが、ひとりでに閉じるのを待つ時間 */
const BLANK_MS = 1000;

/** ページの中で動かす関数の、そのまま呼べる書き方。「init() {…}」のような短い書き方も直す。動かないものを黙って渡さない */
export function sourceOf(fn: Function): string {
  const text = String(fn); const fits = [text, text.replace(/^(async\s+)?/, '$1function ')].find((s) => { try { new Function(`return (${s})`); return true; } catch { return false; } });
  if (!fits) throw new AbortError('書かれた関数を、ページの中で動かせません', ['() => { … } の形で、関数をその場に書いてください']); return fits;
}
/** 新しいタブでは2か所から入れるので、1つのページでは1回だけ動くようにします */
const once = (source: string) => `(() => { const k = Symbol.for('anomalyhunt.init'); if (window[k]) return; Object.defineProperty(window, k, { value: true }); ${source}; })()`;
/** 例外の文の、人に見せる部分。長い文や、積み重なった呼び出しの跡は出さない。短くしてからでは、切れた値を伏せられないので、先に伏せる */
const brief = (text: string, mask: Mask) => { const [line] = plainText(text, mask).split('\n'); return line.length > 300 ? `${line.slice(0, 300)}…` : line || '（説明のない例外）'; };

/** Chrome の1つのタブに対する操作 */
abstract class ChromiumTab extends PlaywrightSurface {
  tab!: Page;
  protected cdp!: CDPSession;
  windowId = 0;
  /** 元のタブとは別のウィンドウに開いた */
  apart = false;
  protected inset = { x: 0, y: 0 };
  protected headless = false;
  /** ウィンドウとは別に決めている、表示の大きさ */
  protected sized?: { width: number; height: number };
  /** 同時に動く、ほかの実行のブラウザと見分けるための目印 */
  protected abstract readonly mark: string;
  protected async page() { return this.tab; }
  /** シナリオの途中で、ウィンドウを動かしたとき */
  protected abstract movedBy(windowId: number): void;
  /** 開いているタブのすべてに、同じことをする */
  protected abstract everyTab(go: (t: ChromiumTab) => unknown, scheme?: 'light' | 'dark'): Promise<void>;
  protected abstract fronted(tab: ChromiumTab): void;
  /** ダウンロードを待ち受けているか */
  protected abstract readonly downloading: boolean;

  /** 表示の大きさを差し替える前に、ツールバーの高さを測る */
  protected async measure() {
    let last = '';
    for (let i = 0; i < 20; i++) {
      const [ow, oh, iw, ih] = await this.tab.evaluate(() => [outerWidth, outerHeight, innerWidth, innerHeight]);
      this.inset = { x: (ow - iw) / 2, y: oh - ih };
      const now = JSON.stringify(this.inset);
      if (now === last && ih > 0 && (this.headless || oh > ih)) break;
      last = now; await delay(100);
    }
  }
  /** ウィンドウを並べて表示する画面（sway・i3）では、管理役に頼まないと動かせない。大きさは、遅れて届く */
  protected async place(bounds: { left: number; top: number; width?: number; height?: number }) {
    const { left, top, width, height } = bounds, to = width === undefined || height === undefined ? [left, top] : [left, top, width, height];
    const { bounds: b } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId });
    // どのウィンドウかを、動かす前に決める。2つ以上あれば、題名と、いまの位置で選ぶ。題名のないページでは、URL が題名になる。後ろには、ブラウザの名前が付く
    const title = !this.headless && this.tab.context().pages().length > 1 ? `${await this.tab.title() || this.tab.url().replace(/^https?:\/\//, '')} - ` : undefined;
    const ids = !this.headless && await float({ owner: this.mark, title, near: [b.left ?? 0, b.top ?? 0, b.width ?? 0, b.height ?? 0] });
    await this.cdp.send('Browser.setWindowBounds', { windowId: this.windowId, bounds });
    if (!ids) return; for (const xid of ids) await float({ xid, to }); if (to.length < 4) return;
    for (const until = Date.now() + 2000; Date.now() < until; await delay(50)) { const { bounds: b } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId }); if (Math.abs((b.width ?? 0) - to[2]) < 8 && Math.abs((b.height ?? 0) - to[3]) < 8) break; }
    await delay(150);
  }
  async emulate(view?: { width: number; height: number }) {
    if (view) await this.cdp.send('Emulation.setDeviceMetricsOverride', { ...view, deviceScaleFactor: 0, mobile: this.touch }); else if (this.sized) await this.cdp.send('Emulation.clearDeviceMetricsOverride');
    this.sized = view;
  }
  async setColorScheme(colorScheme: 'light' | 'dark') { this.guard(); await this.everyTab((t) => t.tab.emulateMedia({ colorScheme }), colorScheme); }
  override async front() { await super.front(); this.fronted(this); }
  async bounds(): Promise<WindowBounds> {
    const { bounds: b } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId });
    const [width, height] = await this.tab.evaluate(() => [innerWidth, innerHeight]); return { x: b.left ?? 0, y: b.top ?? 0, width, height };
  }
  async setBounds(want: Partial<WindowBounds>) {
    this.guard(); this.movedBy(this.windowId); const now = await this.bounds(); const view = { width: want.width ?? now.width, height: want.height ?? now.height };
    const size = want.width !== undefined || want.height !== undefined;
    await this.place({ left: want.x ?? now.x, top: want.y ?? now.y, ...(size ? { width: Math.max(MIN_WINDOW_WIDTH, view.width + this.inset.x * 2), height: view.height + this.inset.y } : {}) });
    if (size) await this.everyTab((t) => t === this || !t.apart && !this.apart ? t.emulate(view) : undefined);
  }
  /** 内側を公開しない部品は、ページの中からは見つけられない。ブラウザの側から探し、あれば見えているとみなす */
  override async shows(texts: string[]) {
    if (await super.shows(texts)) return true;
    const { root } = await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const stack = [root];
    for (let n = stack.pop(); n; n = stack.pop()) {
      if (n.shadowRootType === 'closed') return true;
      stack.push(...n.children ?? [], ...n.shadowRoots ?? [], ...n.contentDocument ? [n.contentDocument] : []);
    }
    return false;
  }
  async open(url: string) {
    this.guard();
    // ファイルを返す URL では、ページは変わらず、開けなかったという例外になる。待ち受けているときは、それでよい
    await this.tab.goto(url, { waitUntil: 'load', timeout: 30_000 }).catch((e) => { if (!this.downloading || !/Download is starting/.test(messageOf(e))) throw e; });
  }
  async back() { this.guard(); await this.tab.goBack({ waitUntil: 'load' }); }
  async reload() { this.guard(); await this.tab.reload({ waitUntil: 'load' }); }
  async type(text: string) { this.guard(); await this.tab.keyboard.type(text); }
  async key(key: string, modifiers: string[]) { this.guard(); await this.tab.keyboard.press([...modifiers, key].join('+')); }
  screenshot() { return this.tab.screenshot(); }
  async toScreen(rect: Rect) {
    if (this.adrift) return null;
    const { bounds } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId });
    if (bounds.windowState === 'minimized' || bounds.left === undefined || bounds.top === undefined) return null;
    // Windows と、縁を付ける Linux の画面では、左右と同じ太さの縁が、下にも付く
    return { x: bounds.left + this.inset.x + rect.x, y: bounds.top + this.inset.y - this.inset.x + rect.y, width: rect.width, height: rect.height };
  }
}

/** シナリオが受け取った、新しいタブ。Cookie と通信の差し替えは、元のタブと同じものを使います */
class NewTab extends ChromiumTab {
  readonly view: string; protected readonly mark: string; private settling = false;
  /** 操作できるようになるまで */
  readonly ready: Promise<void>;
  constructor(private root: ChromiumSurface, private opener: ChromiumTab, tab: Page) {
    super(); this.view = root.view; this.tab = tab; const { mark, headless, adrift, appUrl } = root.shared; this.mark = mark; this.headless = headless; this.adrift = adrift; this.appUrl = appUrl;
    this.watchDialogs(tab);
    // 用が済んで、すぐに閉じるタブもある。閉じたことは、次に操作したときに分かる
    this.ready = this.setUp().catch((e) => { if (!tab.isClosed()) throw e; }); this.ready.catch(() => {});
  }
  protected override get touch() { return this.root.shared.touch; }
  protected contextOf() { return this.tab.context(); }
  protected get downloading() { return this.root.shared.downloading; }
  protected movedBy(windowId: number) { this.root.movedWindow(windowId); }
  protected everyTab(...args: Parameters<ChromiumSurface['everyTab']>) { return this.root.everyTab(...args); }
  protected fronted(tab: ChromiumTab) { this.root.fronted(tab); }
  private async setUp() {
    const { init, scheme, windowId, inset, sized, area } = this.root.shared;
    if (init) await this.tab.addInitScript(init);
    this.cdp = await this.session(this.tab); ({ windowId: this.windowId } = await this.cdp.send('Browser.getWindowForTarget'));
    await this.tab.emulateMedia({ colorScheme: scheme ?? null });
    // 画面を出さない Chromium では、ただのタブも、別のウィンドウの番号になる
    this.apart = this.windowId !== windowId && (!this.headless || await this.tab.evaluate(() => !(window as unknown as { toolbar: { visible: boolean } }).toolbar.visible)); if (!this.apart) this.inset = inset;
    else {
      // 大きさを決めて開いた、別のウィンドウ。操作パネルの下や、画面の外に出ていたら寄せる
      if (!this.headless) await float({ owner: this.mark }); await this.measure(); const { bounds: b } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId });
      const to = this.headless ? null : fitInto({ x: b.left ?? 0, y: b.top ?? 0, width: b.width ?? 0, height: b.height ?? 0 }, area); if (to) await this.cdp.send('Browser.setWindowBounds', { windowId: this.windowId, bounds: { left: to.x, top: to.y } });
    }
    if (sized && (!this.apart || this.touch)) await this.emulate(sized);
  }
  protected override guard() { super.guard(); this.root.complain(); if (this.tab.isClosed() && !this.settling) throw new CheckError('このタブは、もう閉じています'); }
  override async route(...args: Parameters<PlaywrightSurface['route']>) { this.guard(); await this.root.route(...args); }
  awaitTab() { return this.root.awaitTab(this); }
  awaitDownload() { return this.root.awaitDownload(); }
  /** 閉じた後でも、答えの決まっていないダイアログなどが起きていたら知らせます */
  override async settle() { this.settling = true; try { await super.settle(); } finally { this.settling = false; } }
  async alive() { return !this.tab.isClosed(); }
  async close() {
    try { await this.settle(); } finally {
      await this.tab.close().catch(() => {});
      await (await this.opener.alive() ? this.opener : this.root).front();
    }
  }
  // 起動と、データの片付けは、元のタブが受け持つ
  async preflight() {} async launch() {} override async clearOwnData() {} protected async clearCookies() {}
}

/** 待ち受けている新しいタブ */
interface AwaitedTab { opener: ChromiumTab; got?: NewTab }
interface AwaitedDownload { got?: Download; /** そのために開いた空のタブを、もう見のがしたか */ blank?: boolean }
let browsers = 0;
/** Playwright が既定で付ける引数のうち、こちらの引数と重なりうるもの。1回だけ調べる */
let usual: Promise<string[]> | undefined;
/** Chrome の PC 表示とモバイル表示。毎回、使い捨ての一時プロファイルで起動します。 */
export class ChromiumSurface extends ChromiumTab {
  private browser?: Browser;
  private context?: BrowserContext;
  private area!: Rect;
  private opened?: BrowserOptions;
  private scripts: string[] = [];
  /** いまのウィンドウの時刻の地域。開くときにしか決められない */
  private zone?: string;
  private init?: string; private scheme?: 'light' | 'dark';
  private moved = false; protected readonly mark = `anomalyhunt-${process.pid}-${++browsers}-browser`;
  /** シナリオが受け取った新しいタブと、いま待ち受けているもの */
  private tabs: NewTab[] = []; private waiting?: AwaitedTab; private early?: { dispose(): Promise<void> };
  /** いちばん後に手前へ出したタブ */
  private current: ChromiumTab = this;
  /** ダウンロードと、いま待ち受けているもの。blanks は、そのために開いたかを見きわめている、空のタブ */
  private downloads = new Set<Download>(); private catching?: AwaitedDownload; private blanks = new Set<Promise<void>>();
  /** いまの項目の印。前の項目で始まった通信や待ち受けの結果が、後から届いても、いまの項目のものとみなさない */
  private era = {}; private born = new WeakMap<Request, object>();
  /** 失敗とみなすと決めたことと、起きたもの */
  private watch: { page: boolean; server: boolean | RegExp[] } = { page: false, server: false }; private troubles = new Map<string, (mask: Mask) => string>();

  constructor(readonly view: 'pc' | 'mobile', private given: string[] = []) { super(); }
  protected override get touch() { return this.view === 'mobile'; }
  protected contextOf() { return this.context!; }
  protected get downloading() { return !!this.catching; }
  protected movedBy() { this.moved = true; }
  async everyTab(go: (t: ChromiumTab) => unknown, scheme = this.scheme) { this.scheme = scheme; for (const t of [this, ...this.tabs]) if (!t.tab.isClosed()) await go(t); }
  fronted(tab: ChromiumTab) { this.current = tab; }
  /** 受け取ったタブの操作でも、受け取っていないタブが開いたことに気づけるように */
  complain() { if (this.unsupported) super.guard(); }
  movedWindow(windowId: number) { if (windowId === this.windowId) this.moved = true; }
  /** 新しいタブが、元のタブとそろえるもの */
  get shared() { const { mark, headless, adrift, appUrl, touch, downloading, init, scheme, windowId, inset, sized, area } = this; return { mark, headless, adrift, appUrl, touch, downloading, init, scheme, windowId, inset, sized, area }; }

  private async start(extra: { headless: boolean; args?: string[] }, probe = false): Promise<Browser> {
    const errors: string[] = [];
    for (const channel of ['chrome', 'msedge', undefined]) {
      try { return await chromium.launch({ ...extra, chromiumSandbox: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, ...(channel ? { channel } : {}), ...(probe ? {} : { ignoreDefaultArgs: ['--enable-automation'] }) }); }
      catch (e) { const all = messageOf(e); errors.push(`${channel ?? 'chromium'}: ${all.split('\n')[0]}${/No usable sandbox/i.test(all) ? '（サンドボックスを使えません: No usable sandbox）' : ''}`); }
    }
    throw new AbortError('使えるブラウザが見つかりません', [...(!probe && this.given.length ? ['引数を足さなければ起動できます。設定の chromeArgs を見直してください'] : ['Google Chrome をインストールしてください']), ...(OS === 'linux' ? ['Google Chrome を入れられない環境では、代わりに Chromium を使えます: npx playwright-core install --with-deps chromium'] : []), ...(errors.some((e) => /sandbox/i.test(e)) ? SANDBOX_HINTS : []), ...errors], 'preflight');
  }

  /** ブラウザを、画面を出さずに一度だけ開いて閉じます。使えることを確かめ、既定の引数も調べます */
  async preflight() {
    const b = await this.start({ headless: true, args: ['--enable-automation'] }, true);
    try { usual = Promise.resolve(await usualArgs(b).catch(() => [])); } finally { await b.close(); }
  }

  async launch({ url, area, headless = false }: Pick<AppStart, 'url' | 'area' | 'headless'>) {
    this.appUrl = url; this.area = area; this.headless = headless; this.adrift = !headless && !await canPoint().catch(() => true);
    if (!usual) await this.preflight();
    // ウィンドウの位置と大きさは、引数では決めない。ページが大きさを決めて開く、別のウィンドウにも効いてしまう。開いた後に置き直す
    const own = ['--disable-save-password-bubble', '--disable-features=Translate', ...(OS === 'linux' && !headless ? [...linuxBrowserArgs(!this.adrift), `--class=${this.mark}`] : [])];
    this.browser = await this.start({ headless, args: mergeChromeArgs(own, this.given, (await usual!).filter((a) => headless || !a.startsWith('--blink-settings'))) });
    await this.openWindow();
  }
  /** まっさらなウィンドウを開きます */
  private async openWindow(zone?: string) {
    this.zone = zone; this.sized = undefined; this.scripts = []; this.tabs = []; this.downloads.clear();
    const context = this.context = await this.browser!.newContext({ viewport: null, locale: 'ja-JP', colorScheme: null, ...(zone ? { timezoneId: zone } : {}), ...(this.touch ? { hasTouch: true, userAgent: MOBILE_UA } : {}) });
    this.tab = await context.newPage();
    this.cdp = await this.session(this.tab);
    await this.cdp.send('Page.enable'); // 有効にしておかないと、ページを開く前の処理が動かない
    ({ windowId: this.windowId } = await this.cdp.send('Browser.getWindowForTarget'));
    if (!this.headless) await float({ owner: this.mark });
    await this.measure();
    await this.resize();
    this.watchDialogs(this.tab);
    context.on('page', (p) => this.arrived(p));
    context.on('download', (d) => { this.downloads.add(d); if (this.catching && !this.catching.got) this.catching.got = d; });
    context.on('weberror', (e) => { if (this.watch.page) { const text = messageOf(e.error()); this.troubles.set(text, (mask) => `ページのスクリプトで、受け止められていない例外が起きました: ${brief(text, mask)}`); } });
    context.on('request', (q) => { this.born.set(q, this.born.get(q.redirectedFrom() ?? q) ?? this.era); });
    context.on('response', (r) => {
      const { server } = this.watch, status = r.status(), q = r.request(); if (!server || status < 500 || status > 599 || this.faked.has(q) || this.born.get(q) !== this.era) return;
      if (server === true || server.some((re) => re.test(r.url()))) { const url = r.url(), method = q.method(); this.troubles.set(`${status} ${method} ${url}`, (mask) => `サーバーが ${status} を返しました（${method} ${shownUrl(url, mask)}）`); }
    });
    await this.tab.bringToFront();
  }
  /** 新しいタブが開いたとき */
  private arrived(p: Page) {
    const w = this.waiting; if (w && !w.got) { this.tabs.push(w.got = new NewTab(this, w.opener, p)); return; }
    const shut = () => p.close().then(async () => { if (await this.current.alive()) await this.current.front(); }).catch(() => {});
    const { era } = this, refuse = () => { if (era === this.era) this.unsupported = '新しいタブが開きました（t.newTab で受け取っていないため、閉じました）'; void shut(); };
    // 別のタブで開くリンクからのダウンロードでは、空のタブが開き、ひとりでに閉じる。画面を出さない Chromium では、空のまま残る
    const c = this.catching; if (!c || p.url() !== '') return refuse();
    const look = (async () => {
      // サーバーの答えが遅いと、ダウンロードの知らせは後から来る
      while (this.catching === c && !c.got && p.url() === '') await delay(50);
      for (const until = Date.now() + BLANK_MS; Date.now() < until && !p.isClosed(); await delay(50)) if (p.url() !== '') return refuse();
      if (!c.got || c.blank) return refuse(); c.blank = true; if (!p.isClosed()) await shut();
    })();
    this.blanks.add(look); void look.finally(() => this.blanks.delete(look));
  }
  async awaitTab(opener: ChromiumTab = this) {
    this.guard(); if (this.waiting) throw new CheckError('t.newTab の中に、t.newTab は書けません');
    const w: AwaitedTab = this.waiting = { opener };
    // 開いたタブの最初のページでも、ページのコードより先に動くように、開く前に入れておく
    if (this.init) this.early = await this.context!.addInitScript(this.init).catch((e) => { this.waiting = undefined; throw e; });
    return {
      tab: async (): Promise<Surface | undefined> => { if (!w.got) return undefined; await w.got.ready; this.current = w.got; return w.got; },
      end: async () => { if (this.waiting === w) await this.stopWaiting(); },
    };
  }
  private async stopWaiting() { const { early } = this; this.waiting = this.early = undefined; await early?.dispose().catch(() => {}); }
  awaitDownload() {
    this.guard(); if (this.catching) throw new CheckError('t.download の中に、t.download は書けません');
    const c: AwaitedDownload = this.catching = {};
    return {
      started: () => !!c.got,
      file: async () => {
        const d = c.got!, why = await d.failure(); if (why) throw new CheckError(`ダウンロードが、途中で失敗しました（${why}）`);
        const bytes = await readFile(await d.path()); this.downloads.delete(d); await d.delete().catch(() => {}); return { name: d.suggestedFilename(), bytes };
      },
      end: () => { if (this.catching === c) this.catching = undefined; },
    };
  }
  trouble(mask: Mask = (s) => s) { return [...new Set([...this.troubles.values()].map((show) => show(mask)))].slice(0, 5).join('\n') || undefined; }
  override async settle(mask?: Mask) {
    await Promise.allSettled([...this.blanks]);
    try { for (const t of this.tabs) await t.settle(); } finally { await super.settle(); }
    const why = this.trouble(mask); if (why) throw new CheckError(why);
  }

  /** 表示領域の大きさに合わせて、ウィンドウを置きます。省くと、既定の大きさです */
  private async resize(want = this.opened?.viewport) {
    const { area, inset, touch } = this; const base = touch ? MOBILE : { width: Math.min(1280, area.width), height: 900 };
    const view = want ?? { width: base.width, height: Math.min(base.height, area.height - inset.y) };
    // ウィンドウは、狭すぎる大きさや、画面に収まらない大きさにはできない。中の表示の大きさだけを、頼まれたとおりにする
    const width = Math.min(area.width, Math.max(MIN_WINDOW_WIDTH, view.width + inset.x * 2)), height = Math.min(area.height, view.height + inset.y);
    const left = area.x + Math.max(0, Math.round((area.width - width) / 2));
    await this.place({ left, top: area.y, width, height });
    await this.emulate(touch || !!want ? view : undefined);
  }
  async setArea(area: Rect) { if (JSON.stringify(area) === JSON.stringify(this.area)) return; this.area = area; await this.resize(); }

  protected override guard() {
    if (this.tab.isClosed()) throw new CheckError('ブラウザのウィンドウが閉じられました');
    super.guard();
  }
  /** ページを開く前にそろえます。前の項目の分は、いつも外してから始めます */
  async arrange(options: BrowserOptions = {}) {
    const timezone = options.timezone || undefined;
    if (timezone !== this.zone) {
      const refused = () => new AbortError(`browser.timezone の「${timezone}」は使えません`, ["'Asia/Tokyo' のような名前で書いてください"]);
      try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw refused(); }
      // 新しいタブにも初めから効くのは、開くときに決めたものだけ。並べて表示する画面で取り違えないように、前のウィンドウを先に閉じる
      const before = this.zone; await this.context!.close();
      try { await this.openWindow(timezone); } catch (e) {
        // Node.js では使える名前でも、Chrome では使えないことがある。ウィンドウは、残しておく
        if (!/Invalid timezone/i.test(messageOf(e))) throw e; await this.context!.close().catch(() => {}); await this.openWindow(before); throw refused();
      }
    }
    await this.apply(options);
  }
  private async apply(options: BrowserOptions) {
    const { cdp } = this; const before = this.opened?.viewport; this.opened = options;
    await this.context!.unrouteAll({ behavior: 'ignoreErrors' });
    for (const identifier of this.scripts.splice(0)) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await this.tab.emulateMedia({ colorScheme: options.colorScheme ?? null }); this.scheme = options.colorScheme; this.init = undefined;
    if (options.init) {
      const { run, arg } = typeof options.init === 'function' ? { run: options.init, arg: undefined } : options.init;
      if (typeof run !== 'function') throw new AbortError('browser.init には、関数か { run, arg } を書いてください');
      this.init = once(`(${sourceOf(run)})(${arg === undefined ? '' : JSON.stringify(arg)})`);
      this.scripts.push((await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: this.init })).identifier);
    }
    for (const r of [...options.routes ?? []].reverse()) await this.route(r.url, r.answer); // 後から足したものが優先されるので、逆の順に足す
    if (JSON.stringify(before) !== JSON.stringify(options.viewport) || this.moved) { this.moved = false; await this.resize(); }
    // 前のページで起きたことは、ここまでに届いている
    const { pageError = false, serverError = false } = options.failOn ?? {}; this.troubles.clear(); this.era = {};
    this.watch = { page: pageError, server: Array.isArray(serverError) ? serverError.map((x) => typeof x === 'string' ? globToRegExp(x) : new RegExp(x.source, x.flags.replace(/[gy]/g, ''))) : serverError };
  }
  /** サーバーの答えを待っている新しいタブは、まだ知らされていない。残すと、次の項目に入ってから届く */
  private async closeUnseen() {
    const all = await this.browser!.newBrowserCDPSession();
    try {
      const { targetInfo: own } = await this.cdp.send('Target.getTargetInfo');
      const rest = async () => (await all.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page' && t.browserContextId === own.browserContextId && t.targetId !== own.targetId);
      // 閉じると頼んでから、閉じ終わるまでに、間のある画面もある。待つ間に現れたものも閉じる
      for (const until = Date.now() + 3000; ; await delay(50)) {
        const left = await rest(); if (!left.length) return; if (Date.now() > until) break;
        for (const t of left) await all.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
      }
    } finally { await all.detach().catch(() => {}); }
    // 閉じられないものを残したまま、次の項目へ進まない
    await this.context!.close(); await this.openWindow(this.zone);
  }
  override async clearOwnData() {
    // 前の項目で起きたことや、差し替えた通信を、次の項目へ持ち越さない
    this.era = {}; this.forgetDialogs(); this.tabs = []; this.catching = undefined; await this.stopWaiting(); for (const p of this.context!.pages()) if (p !== this.tab) await p.close().catch(() => {});
    await this.closeUnseen(); this.unsupported = undefined;
    for (const d of this.downloads) void d.cancel().then(() => d.delete()).catch(() => {}); this.downloads.clear();
    await this.apply({}); await this.front();
    // 中身のない 404 を Chrome はエラーにするので、空のページはブラウザの側で返す
    const blank = '**/__anomalyhunt_blank__';
    await this.context!.route(blank, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    try { await super.clearOwnData(); } finally { await this.context!.unroute(blank); }
  }
  protected async clearCookies() {
    await this.context!.clearCookies();
    await this.cdp.send('Storage.clearDataForOrigin', { origin: new URL(this.appUrl).origin, storageTypes: 'all' });
  }
  async alive() { return !!this.browser?.isConnected() && !this.tab.isClosed(); }
  async close() { await this.browser?.close().catch(() => {}); }
}
