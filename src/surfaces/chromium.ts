import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import type { BrowserOptions, Rect, WindowBounds } from '../types.js';
import { AbortError, CheckError, delay, messageOf } from '../core/errors.js';
import { canPoint, float } from '../platform/desktop.js';
import { OS } from '../platform/os.js';
import { PlaywrightSurface } from './playwright-surface.js';
import { linuxBrowserArgs, SANDBOX_HINTS } from './linux-browser.js';
import type { AppStart } from './surface.js';

const MOBILE = { width: 390, height: 844 };
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
/** Chrome のウィンドウは、これより狭くできない */
const MIN_WINDOW_WIDTH = 500;

/** ページの中で動かす関数の、そのまま呼べる書き方。「init() {…}」のような短い書き方も直す。動かないものを黙って渡さない */
export function sourceOf(fn: Function): string {
  const text = String(fn); const fits = [text, text.replace(/^(async\s+)?/, '$1function ')].find((s) => { try { new Function(`return (${s})`); return true; } catch { return false; } });
  if (!fits) throw new AbortError('書かれた関数を、ページの中で動かせません', ['() => { … } の形で、関数をその場に書いてください']); return fits;
}
let browsers = 0;
/** Chrome の PC 表示とモバイル表示。毎回、使い捨ての一時プロファイルで起動します。 */
export class ChromiumSurface extends PlaywrightSurface {
  private browser?: Browser;
  private context?: BrowserContext;
  private tab!: Page;
  private cdp!: CDPSession;
  private windowId = 0;
  private inset = { x: 0, y: 0 };
  private area!: Rect;
  private opened?: BrowserOptions;
  private scripts: string[] = [];
  /** 大きさを、ウィンドウとは別に決めているか */
  private sized = false;

  constructor(readonly view: 'pc' | 'mobile') { super(); }
  protected override get touch() { return this.view === 'mobile'; }
  protected async page() { return this.tab; }
  protected contextOf() { return this.context!; }

  private async start(extra: { headless: boolean; args?: string[] }): Promise<Browser> {
    const errors: string[] = [];
    for (const channel of ['chrome', 'msedge', undefined]) {
      try { return await chromium.launch({ ...extra, chromiumSandbox: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, ...(channel ? { channel } : {}), ignoreDefaultArgs: ['--enable-automation'] }); }
      catch (e) { const all = messageOf(e); errors.push(`${channel ?? 'chromium'}: ${all.split('\n')[0]}${/No usable sandbox/i.test(all) ? '（サンドボックスを使えません: No usable sandbox）' : ''}`); }
    }
    throw new AbortError('使えるブラウザが見つかりません', ['Google Chrome をインストールしてください', ...(errors.some((e) => /sandbox/i.test(e)) ? SANDBOX_HINTS : []), ...errors], 'preflight');
  }

  async preflight() { await (await this.start({ headless: true })).close(); }

  async launch({ url, area, headless = false }: Pick<AppStart, 'url' | 'area' | 'headless'>) {
    this.appUrl = url; this.area = area; this.headless = headless; this.adrift = !headless && !await canPoint().catch(() => true);
    this.browser = await this.start({ headless, args: [`--window-position=${area.x},${area.y}`, `--window-size=${Math.min(1280, area.width)},${area.height}`, '--disable-save-password-bubble', '--disable-features=Translate', ...(OS === 'linux' && !headless ? [...linuxBrowserArgs(!this.adrift), `--class=${this.mark}`] : [])] });
    this.context = await this.browser.newContext({ viewport: null, locale: 'ja-JP', ...(this.touch ? { hasTouch: true, userAgent: MOBILE_UA } : {}) });
    this.tab = await this.context.newPage();
    this.cdp = await this.session(this.tab);
    await this.cdp.send('Page.enable'); // 有効にしておかないと、ページを開く前の処理が動かない
    ({ windowId: this.windowId } = await this.cdp.send('Browser.getWindowForTarget'));
    if (!headless) await float({ owner: this.mark });
    // 表示の大きさを差し替える前に、ツールバーの高さを測る
    let last = '';
    for (let i = 0; i < 20; i++) {
      const [ow, oh, iw, ih] = await this.tab.evaluate(() => [outerWidth, outerHeight, innerWidth, innerHeight]);
      this.inset = { x: (ow - iw) / 2, y: oh - ih };
      const now = JSON.stringify(this.inset);
      if (now === last && ih > 0 && (headless || oh > ih)) break;
      last = now; await delay(100);
    }
    await this.resize();
    this.watchDialogs(this.tab);
    this.context.on('page', (p) => { this.unsupported = '新しいタブが開きました（この版では操作できないため、閉じました）'; void p.close().then(() => this.tab.bringToFront()).catch(() => {}); });
    await this.tab.bringToFront();
  }
  /** 表示領域の大きさに合わせて、ウィンドウを置きます。省くと、既定の大きさです */
  private async resize(want = this.opened?.viewport) {
    const { area, inset, touch } = this; const base = touch ? MOBILE : { width: Math.min(1280, area.width), height: 900 };
    const view = want ?? { width: base.width, height: Math.min(base.height, area.height - inset.y) };
    // ウィンドウは、狭すぎる大きさや、画面に収まらない大きさにはできない。中の表示の大きさだけを、頼まれたとおりにする
    const width = Math.min(area.width, Math.max(MIN_WINDOW_WIDTH, view.width + inset.x * 2)), height = Math.min(area.height, view.height + inset.y);
    const left = area.x + Math.max(0, Math.round((area.width - width) / 2));
    await this.cdp.send('Browser.setWindowBounds', { windowId: this.windowId, bounds: { left, top: area.y, width, height } });
    await this.pinned([left, area.y, width, height]);
    await this.emulate(touch || !!want ? view : undefined);
  }
  /** ウィンドウを並べて表示する画面（sway・i3）では、管理役に頼まないと動かせない。大きさは、遅れて届く */
  private async pinned(to: number[]) {
    if (this.headless || !await float({ owner: this.mark, to }) || to.length < 4) return;
    for (const until = Date.now() + 2000; Date.now() < until; await delay(50)) { const { bounds: b } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId }); if (Math.abs((b.width ?? 0) - to[2]) < 8 && Math.abs((b.height ?? 0) - to[3]) < 8) break; }
    await delay(150);
  }
  private async emulate(view?: { width: number; height: number }) {
    if (view) await this.cdp.send('Emulation.setDeviceMetricsOverride', { ...view, deviceScaleFactor: 0, mobile: this.touch }); else if (this.sized) await this.cdp.send('Emulation.clearDeviceMetricsOverride');
    this.sized = !!view;
  }
  async setArea(area: Rect) { if (JSON.stringify(area) === JSON.stringify(this.area)) return; this.area = area; await this.resize(); }

  protected override guard() {
    if (this.tab.isClosed()) throw new CheckError('ブラウザのウィンドウが閉じられました');
    super.guard();
  }
  /** ページを開く前にそろえます。前の項目の分は、いつも外してから始めます */
  async arrange(options: BrowserOptions = {}) {
    const { cdp } = this; const before = this.opened?.viewport; this.opened = options;
    await this.context!.unrouteAll({ behavior: 'ignoreErrors' });
    for (const identifier of this.scripts.splice(0)) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    // 重ねて指定すると断られるので、いったん外す
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: '' });
    if (options.timezone) await cdp.send('Emulation.setTimezoneOverride', { timezoneId: options.timezone }).catch(() => { throw new AbortError(`browser.timezone の「${options.timezone}」は使えません`, ["'Asia/Tokyo' のような名前で書いてください"]); });
    await this.tab.emulateMedia({ colorScheme: options.colorScheme ?? null });
    if (options.init) {
      const { run, arg } = typeof options.init === 'function' ? { run: options.init, arg: undefined } : options.init;
      if (typeof run !== 'function') throw new AbortError('browser.init には、関数か { run, arg } を書いてください');
      this.scripts.push((await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${sourceOf(run)})(${arg === undefined ? '' : JSON.stringify(arg)})` })).identifier);
    }
    for (const r of [...options.routes ?? []].reverse()) await this.route(r.url, r.answer); // 後から足したものが優先されるので、逆の順に足す
    if (JSON.stringify(before) !== JSON.stringify(options.viewport) || this.moved) { this.moved = false; await this.resize(); }
  }
  async setColorScheme(colorScheme: 'light' | 'dark') { this.guard(); await this.tab.emulateMedia({ colorScheme }); }
  /** シナリオの途中で、ウィンドウを動かしたか */
  private moved = false; private headless = false; /** 同時に動く、ほかの実行のブラウザと見分けるための目印 */ private readonly mark = `anomalyhunt-${process.pid}-${++browsers}-browser`;
  async bounds(): Promise<WindowBounds> {
    const { bounds: b } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId });
    const [width, height] = await this.tab.evaluate(() => [innerWidth, innerHeight]); return { x: b.left ?? 0, y: b.top ?? 0, width, height };
  }
  async setBounds(want: Partial<WindowBounds>) {
    this.guard(); this.moved = true; const now = await this.bounds(); const view = { width: want.width ?? now.width, height: want.height ?? now.height };
    const size = want.width !== undefined || want.height !== undefined;
    await this.cdp.send('Browser.setWindowBounds', { windowId: this.windowId, bounds: { left: want.x ?? now.x, top: want.y ?? now.y, ...(size ? { width: Math.max(MIN_WINDOW_WIDTH, view.width + this.inset.x * 2), height: view.height + this.inset.y } : {}) } });
    await this.pinned([want.x ?? now.x, want.y ?? now.y, ...(size ? [Math.max(MIN_WINDOW_WIDTH, view.width + this.inset.x * 2), view.height + this.inset.y] : [])]);
    if (size) await this.emulate(view);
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
  async open(url: string) { this.guard(); await this.tab.goto(url, { waitUntil: 'load', timeout: 30_000 }); }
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
  override async clearOwnData() {
    // 前の項目で起きたことや、差し替えた通信を、次の項目へ持ち越さない
    this.forgetDialogs(); await this.arrange(); await this.tab.bringToFront();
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
