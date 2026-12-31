import type { ChildProcess } from 'node:child_process';
import { readFile, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, type Dialog, type ElectronApplication, type JSHandle, type Page } from 'playwright-core';
import type { ElectronTarget, LaunchOptions, Rect, Route, WindowBounds } from '../types.js';
import { fitInto } from '../core/area.js';
import { AbortError, BusyError, CheckError, StopError, delay, messageOf, withTimeout } from '../core/errors.js';
import { testFolder, type TestFolder } from '../core/storage.js';
import { appNames, assertExecutable, executableOf } from '../platform/bundle.js';
import { areaOf, float, canPoint, captureWindowPng, inPixels, openHelper } from '../platform/desktop.js';
import { furnishHome, homeEnv, linuxDisplayEnv } from '../platform/home.js';
import { menuName, type Helper } from '../platform/helper.js';
import { OS, run } from '../platform/os.js';
import { inPage } from './in-page.js';
import { linuxBrowserArgs, SANDBOX_HINTS, sandboxWorks } from './linux-browser.js';
import { UsualData } from '../platform/snapshot.js';
import { mayClose, PlaywrightSurface } from './playwright-surface.js';
import type { AppStart, Found, Point, SurfaceTarget } from './surface.js';
import { findInTree, showsInTree, solid, type TreeFound, type UiNode } from './tree.js';

/** アプリに保存先を尋ねる場所の名前。temp は OS が決めるので、確かめない */
const PLACES = ['home', 'appData', 'userData', 'sessionData', 'desktop', 'documents', 'downloads', 'music', 'pictures', 'videos', 'logs', 'crashDumps'];
/** まだないフォルダは、ある親までの本当の場所で比べる */
async function real(p: string): Promise<string> { return realpath(p).catch(async () => path.dirname(p) === p ? p : path.join(await real(path.dirname(p)), path.basename(p))); }
/** Electron の本体の場所。決めていなければ、プロジェクトに入っているものを使います */
export async function electronBinary(dir: string, given?: string): Promise<string> {
  if (given) return executableOf(path.resolve(dir, given));
  try { return createRequire(path.join(dir, 'package.json'))('electron') as string; }
  catch (e) { throw new AbortError('このプロジェクトに Electron が見つかりません', ['npm install を済ませてください', '別の場所にあるものを使うときは、設定の electron に、本体の場所を書いてください', messageOf(e).split('\n')[0]], 'preflight'); }
}

const OLD_ELECTRON = 'テストするアプリの Electron が古いと、外から操作できません（Playwright が、Node.js 20.16 以降を含む Electron を必要とします）。Electron 30.5.1 以降に上げてください';
/** 外から操作できない古い Electron を、起動の前に断る。アプリは動かさず、本体の Node だけに尋ねる */
export async function assertDrivable(binary: string) {
  const { stdout } = await run(binary, ['-p', "typeof process.getBuiltinModule"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000, windowsHide: true });
  if (stdout.trim() !== 'function') throw new AbortError('この版の Electron のアプリは、外から操作できません', [OLD_ELECTRON], 'preflight');
}

/** ウィンドウが入れ替わる間など、1つも見えないことがある。その間だけ待つ */
const WINDOW_MS = 1000;
/** 選んだことがアプリに届くのを待つ時間。ふつうは 0.4 秒ほどで届く */
const MENU_MS = 3000;
/** 選んだことで重い処理が始まると、アプリはしばらく答えない。それを待つ時間 */
const MENU_BUSY_MS = 10_000;
/** アプリの側では、期限を過ぎたら選ばない。待つ側は、答えが届く分だけ長く待つ。失敗にした後で、選んだことが効かないようにするため */
const LATE_MS = 3000;
/** 見張る操作。evaluate と evaluateMain は、呼ぶ側が制限時間を持つ */
const WATCHED = ['launch', 'begin', 'restart', 'recalibrate', 'front', 'useWindow', 'bounds', 'setBounds', 'find', 'reveal', 'toScreen', 'highlight', 'focused', 'tap', 'doubleTap', 'hover', 'rightClick', 'longPress', 'drag', 'trace', 'attach', 'dropFiles', 'paste', 'select', 'setPicker', 'clearFocused', 'type', 'insert', 'insertEnd', 'key', 'menu', 'open', 'back', 'reload', 'route', 'setColorScheme', 'settle', 'screenshot'];
/** 見張る操作のうち、後から終わっても、アプリの状態を変えないもの */
const READING = ['recalibrate', 'bounds', 'find', 'toScreen', 'highlight', 'focused', 'settle', 'screenshot'];
/** 重い処理をしているだけのこともあるので、長めに待つ */
const STUCK_MS = 30_000;
/** 届いたかを確かめられない項目を選んだ後に、アプリに尋ねるのを控える時間 */
const MENU_GAP_MS = 600;
/**
 * メインプロセスの中で動かし、メニューの項目が選ばれたら分かるようにします。見張れなければ false。
 * 選んでから届くまでの間にアプリの中で処理を動かすと、選んだことが失われたり、アプリが終わったりします。尋ねずに、アプリから知らせてもらいます。
 */
export function watchMenu({ Menu }: Pick<typeof Electron.CrossProcessExports, 'Menu'>, names: string[]): boolean {
  const plain = (s?: string) => (s ?? '').replace(/&(.)/g, '$1').replace(/[….]+$/, '').trim();
  // ソースから起動すると、アプリ名のメニューは「Electron」と出て、アプリの中での名前と違う
  const find = () => { let list = Menu.getApplicationMenu()?.items, hit: any; for (const [depth, name] of names.entries()) { hit = list?.find((i) => i.visible !== false && plain(i.label) === plain(name)) ?? (!depth && plain(name) === 'Electron' ? list?.[0] : undefined); list = hit?.submenu?.items; } return hit; };
  // role の付いた項目は、OS が直接処理するものがあり、アプリには届かない
  let tell!: (heard: boolean) => void, reached = false; const heard = new Promise<boolean>((r) => { tell = r; }), undo: (() => void)[] = [], seen = new Set();
  const stop = () => { for (const f of undo.splice(0)) f(); tell(reached); };
  const watch = () => {
    const item = find(); if (!item || item.role || item.submenu || typeof item.click !== 'function') return false;
    if (seen.has(item)) return true; seen.add(item); // 同じメニューを、もう一度設定するアプリがある
    // 見張る間に、アプリが処理を差し替えることもある。差し替えは受け取っておき、選ばれたら新しいほうを動かす
    // 今の処理を取り出して包み直すアプリもあるので、取り出される関数は、そのときの処理を直接呼ぶ（後の差し替えをたどると、自分に戻って終わらない）
    const own = new Map<unknown, unknown>(), wrap = (f: any) => { const mine = (...a: unknown[]) => { reached = true; stop(); return f?.apply(item, a); }; own.set(mine, f); return mine; };
    let now = wrap(item.click); const put = (as: PropertyDescriptor) => Object.defineProperty(item, 'click', { configurable: true, enumerable: true, ...as });
    put({ get: () => now, set: (f) => { now = wrap(own.has(f) ? own.get(f) : f); } }); undo.push(() => put({ value: own.get(now), writable: true })); return true;
  };
  if (!watch()) return false;
  // 手前に出たときなどに、メニューを作り直すアプリがある。前の項目が選ばれることもあるので、どちらも見張る
  const put = Menu.setApplicationMenu, renew: typeof put = (menu) => { put.call(Menu, menu); if (!reached) watch(); };
  Menu.setApplicationMenu = renew; undo.push(() => { if (Menu.setApplicationMenu === renew) Menu.setApplicationMenu = put; });
  // やめたときまでに、届いていれば true
  (globalThis as any).anomalyhuntMenu = { heard, off: () => { stop(); return reached; } };
  return true;
}
/** Linux の OS のダイアログ。Electron は GTK で描くが、その部品を読み上げの仕組みに伝えない */
interface Box { id: number; title: string; texts: string[]; buttons: string[] }
/** アプリの中で動かし、開いているダイアログの中身を、ファイルに書き出させる仕掛け */
const WINDOWS_PREPARE = fileURLToPath(new URL('../../ui/windows.cjs', import.meta.url));
const LINUX_PREPARE = fileURLToPath(new URL('../../ui/linux.cjs', import.meta.url));
/** OS が描いた部品か */
const isNative = (found?: Found) => !!(found as TreeFound | undefined)?.node;
/** 読み込みを待つ。起動の画面は、読み終わる前に閉じることがある */
export async function loaded(p: Pick<Page, 'waitForLoadState' | 'evaluate' | 'isClosed'>) {
  // 起動の 100 回に 1 回ほど、読み終わっているのに、Playwright が知らせを受け損ねて待ち続ける。ページにも尋ねる
  let over = false; const told = p.waitForLoadState('load'), ask = () => p.evaluate(() => document.readyState === 'complete' && location.href !== 'about:blank').catch(() => false);
  const asked = (async () => { for (await delay(1000); !over && !p.isClosed(); await delay(500)) if (await ask()) return; return told; })();
  try { await Promise.race([told, asked]); } catch (e) { if (!p.isClosed()) throw e; } finally { over = true; }
}
/** Electron のアプリ。画面の中はウェブと同じように、OS のダイアログとメニューは OS ごとの操作役で扱います。 */
export class ElectronSurface extends PlaywrightSurface {
  readonly view = 'electron';
  private app?: ElectronApplication; private helper?: Helper; private folder!: TestFolder; private options!: AppStart; private pid = 0;
  private inDialog = false; private field?: number[]; /** 欄を決めてから、まだ打っていないか */ private fresh = false; private start = '/'; private launchOptions?: LaunchOptions; private usual?: UsualData; private chosen?: Page; /** 見える位置に収めたウィンドウ */ private placed?: Page;
  /** 終わったアプリの process() は読めないので、起動したときに控えておく */
  private proc?: ChildProcess;
  private kill = () => { this.proc?.kill('SIGKILL'); };
  private get running() { return !!this.app && this.proc?.exitCode === null && this.proc.signalCode === null; }
  private live() { if (!this.running) throw new CheckError('アプリが終了しました'); return this.app!; }
  constructor(private target: ElectronTarget, private name: string, private dir: string, private binary?: string) {
    super(); for (const k of WATCHED) { const act = (this as any)[k]; if (act) (this as any)[k] = (...a: unknown[]) => this.watched(act.apply(this, a), !READING.includes(k)); }
  }
  /** 閉じるまで止まるダイアログの間は、アプリの主プロセスが答えず、それを待つ操作は終わらない。操作の間、答えているかを見張り、答えない時間が続いたら、待つのをやめる。
   *  キーを押すなどの操作は、送りかけのものを取り消せず、答えるようになったときに効いてしまう。アプリを止めて、効かないようにする */
  private async watched<T>(work: Promise<T>, acts: boolean): Promise<T> {
    let timer: NodeJS.Timeout | undefined, over = false, gave = false;
    const stuck = new Promise<never>((_, reject) => {
      const ask = () => {
        const app = this.running ? this.app : undefined, next = () => { clearTimeout(timer); if (!over) timer = setTimeout(ask, 1000); }; if (!app) return next();
        timer = setTimeout(() => { gave = true; reject(new BusyError('アプリが答えません。閉じるまで止まるダイアログが開いていないかを確かめてください')); }, STUCK_MS); app.evaluate(() => 0).then(next, next);
      };
      timer = setTimeout(ask, 1000);
    });
    try { return await Promise.race([work, stuck]); } catch (e) {
      if (!acts || !(e instanceof BusyError) || !gave) throw e;
      const p = this.proc!; if (this.running) { p.kill('SIGKILL'); for (let i = 0; i < 30 && this.running; i++) await delay(100); } await Promise.race([work.catch(() => {}), delay(3000)]);
      throw new CheckError(`アプリが ${STUCK_MS / 1000} 秒答えないので、送りかけの操作が後から効かないように、アプリを止めました。閉じるまで止まるダイアログが開いていないかを確かめてください`);
    } finally { over = true; clearTimeout(timer); }
  }
  get appDir() { return this.folder?.dir; }
  private get home() { return this.target.isolation === 'home'; }

  async preflight() {
    (await openHelper(this.dir)).close();
    const binary = this.target.path ? path.resolve(this.dir, this.target.path) : await electronBinary(this.dir, this.binary);
    if (!this.target.path) await assertDrivable(binary); // 配布と同じ形では、アプリが動き出すことがあるので、尋ねない
    if (OS !== 'linux' || this.unsandboxed) return; if (await sandboxWorks(binary)) return;
    const helper = path.join(path.dirname(binary), 'chrome-sandbox');
    // 安全の仕組みなので、黙って外さない
    throw new AbortError('この OS の設定では、Electron のアプリをサンドボックス付きで起動できません', [`次のコマンドで、Electron の補助のプログラムに権限を付けると、使えるようになります: sudo chown root ${JSON.stringify(helper)} && sudo chmod 4755 ${JSON.stringify(helper)}`, "サンドボックスなしで動かしてよければ、実行先に electronArgs: ['--no-sandbox']（path で起動するときは args）を書いてください"], 'preflight');
  }
  private get unsandboxed() { return [...this.target.electronArgs ?? [], ...this.target.args ?? []].includes('--no-sandbox'); }
  async launch(options: AppStart) {
    this.options = options; this.appUrl = options.url;
    this.folder = await testFolder(this.dir, `${this.home ? 'home' : 'app'}-${this.name}`);
    if (this.home) { this.usual = new UsualData(await this.names()); await this.furnish(); }
    this.helper = await openHelper(this.dir); this.adrift = !await canPoint(this.dir);
    await this.begin('/', options.launch);
  }
  protected contextOf() { return this.app!.context(); }
  /** 画面を出さない実行では、枠を描かない。OS のダイアログの部品は、ページの中にはなく、アプリが答えないこともある */
  override async highlight(r: Rect | null, found?: Found) { if (!this.options.headless && !isNative(found)) await super.highlight(r); }
  private routes: [Route['url'], Route['answer']][] = [];
  override async route(url: Route['url'], answer: Route['answer']) { this.routes.push([url, answer]); await super.route(url, answer); }
  async setArea(area: Rect, shared: boolean) { this.options = { ...this.options, area, shared }; }
  /** 閉じるまで止まるダイアログの間は、アプリが答えない。手前には、そのダイアログがある */
  override async front() { if (!this.options.headless && !(await this.dialogs().catch(() => [])).some((d) => d.role === 'dialog')) await (await this.app!.browserWindow(await this.page())).evaluate((w) => { w.show(); w.focus(); }); }
  private async furnish() { if (this.home) await furnishHome(this.folder.dir); }
  /** 普段のデータの場所に付く、アプリの名前。ソースからの起動では、本体の識別子はどのアプリも同じなので使わない */
  private async names(): Promise<string[]> {
    if (this.target.path) return appNames(path.resolve(this.dir, this.target.path));
    for (let at = path.resolve(this.dir, this.target.entry ?? '.'), up = path.dirname(at); ; at = up, up = path.dirname(at)) {
      const p = await readFile(path.join(at, 'package.json'), 'utf8').then((t) => JSON.parse(t), () => null); const names = [p?.productName, p?.name].filter((n) => typeof n === 'string' && n); if (names.length) return names;
      if (at === this.dir || at === up) break;
    }
    throw new AbortError('アプリの名前が分からず、普段のデータが書き換わっていないかを確かめられないため、起動せずに中止しました', ['アプリの package.json に、name か productName を書いてください'], 'safety');
  }
  async begin(start: string, launch?: LaunchOptions) { this.forgetDialogs(); this.routes = []; await this.startWith(start, launch, true); }
  private async startWith(start: string, launch: LaunchOptions | undefined, place: boolean) {
    this.start = start; this.launchOptions = launch; this.chosen = this.placed = undefined;
    const { entry, path: packaged } = this.target; const args = launch?.args ?? this.target.args ?? [], first = launch?.electronArgs ?? this.target.electronArgs ?? [];
    if (packaged && first.length) throw new AbortError('electronArgs は、entry で起動するときだけ使えます（配布と同じ形のアプリは、Node の先読みなどの引数を受け取りません）', ['項目の launch か、実行先の electronArgs を見直してください']);
    const executablePath = packaged ? await executableOf(path.resolve(this.dir, packaged)) : await electronBinary(this.dir, this.binary);
    if (packaged) await assertExecutable(executablePath);
    const home = this.folder.dir, { headless } = this.options, x11 = OS === 'linux' && !this.adrift;
    const env = Object.fromEntries(Object.entries({ ...process.env, ...this.options.env, ...this.target.env, ...launch?.env, ...(this.home ? await homeEnv(home) : {}), ...(OS === 'linux' ? linuxDisplayEnv(x11) : {}), ANOMALYHUNT: '1', ELECTRON_RUN_AS_NODE: undefined }).filter(([, v]) => v !== undefined)) as Record<string, string>;
    const linux = OS === 'linux' ? { file: path.join(path.dirname(home), `${path.basename(home)}.dialogs.json`), keys: !!this.home, pick: this.adrift, tiler: headless || this.adrift ? '' : process.env.SWAYSOCK ? 'swaymsg' : process.env.I3SOCK ? 'i3-msg' : '' } : null;
    if (linux) { this.places.clear(); await rm(this.boxFile = linux.file, { force: true }); if (!packaged) env.ANOMALYHUNT_LINUX = JSON.stringify(linux); }
    const redirect = OS === 'windows' && !!this.home && !packaged; if (redirect) env.ANOMALYHUNT_HOME = home;
    await this.usual?.remember();
    try {
      this.app = await _electron.launch({ executablePath, args: [
        // ホームを差し替えると、OS のキーチェーンが見つからず、尋ねる画面が開いて止まる。普段のキーチェーンにも触れさせない
        ...(this.home ? OS === 'macos' ? ['--use-mock-keychain'] : OS === 'linux' ? ['--password-store=basic'] : [] : [`--user-data-dir=${home}`]),
        ...(OS === 'linux' ? linuxBrowserArgs(x11) : []),
        ...(linux && !packaged ? ['-r', LINUX_PREPARE] : []), ...(redirect ? ['-r', WINDOWS_PREPARE] : []), ...(headless && !packaged ? ['-r', fileURLToPath(new URL('../../ui/hidden.cjs', import.meta.url))] : []), ...first,
        ...(packaged ? [] : [path.resolve(this.dir, entry ?? '.')]), ...args], cwd: this.dir, env, chromiumSandbox: !this.unsandboxed, colorScheme: null, timeout: 60_000 });
      this.proc = this.app.process(); process.once('exit', this.kill);
      if (linux && packaged) await this.app.evaluate(createRequire(import.meta.url)(LINUX_PREPARE), linux); // 配布と同じ形のアプリには、先に読み込ませられない
      this.pid = await this.app.evaluate(() => process.pid);
      for (const r of this.routes) await super.route(...r); // 開き直しても、差し替えは続ける
      this.app.on('window', (p) => this.watchDialogs(p)); this.app.windows().forEach((p) => this.watchDialogs(p));
      await this.order(); const shown = await this.app.firstWindow({ timeout: 30_000 }); await loaded(shown);
      // 準備ができてから表示するアプリがある。出てこなければ、最初のウィンドウを出す
      for (const until = Date.now() + 10_000; !(await this.visible()).length; await delay(100)) if (Date.now() > until) { if (shown.isClosed()) throw new Error('最初のウィンドウが閉じたまま、次のウィンドウが出ません'); await (await this.app.browserWindow(shown)).evaluate((w) => w.show()); break; }
    } catch (e) {
      await this.stop();
      throw new AbortError(`Electron のアプリを起動できませんでした（${messageOf(e).split('\n')[0]}）`, [...(packaged ? ['配布用のビルドで nodeCliInspect の fuse を無効にしていると、外から操作できません。fuse だけを有効にした、テスト用のビルドを指定してください', OLD_ELECTRON] : []), ...(/sandbox/i.test(messageOf(e)) && OS === 'linux' ? SANDBOX_HINTS : []), 'アプリを手で起動して、最初の画面が出るかを確かめてください']);
    }
    // 起動の画面（スプラッシュ）が、ここで閉じることがある。次のウィンドウでやり直す
    for (const until = Date.now() + 10_000; ;) {
      let page: Page | undefined; this.placed = undefined;
      try {
        page = await this.page(); await loaded(page);
        // 開き直したときは動かさない。アプリが、前の位置に戻すかどうかを確かめられるようにするため
        if (place && !this.target.keepWindowPosition) { this.placed = page; await this.fit(page); }
        await (await this.app.browserWindow(page)).evaluate((w: any, headless) => { if (headless) w.showInactive(); else { w.show(); w.focus(); } }, !!headless); break;
      } catch (e) { this.live(); await delay(200); if (Date.now() > until || !(page ? page.isClosed() : e instanceof BusyError)) throw e; }
    }
    if (start !== '/') await this.open(this.appUrl ? new URL(start, this.appUrl).href : start);
  }
  /** アプリが中央に置いたり、前の位置に戻したりした結果を残す。操作パネルの下や画面の外にはみ出すときだけ寄せる */
  private async fit(page: Page) {
    const win = await this.app!.browserWindow(page), { area, shared } = this.options; await this.pinned(win);
    // 並べて表示する画面では、浮かせた後の大きさが遅れて届く。並べられたときの大きさを、アプリの大きさとみなさない
    await win.evaluate(async (w: any) => { const want = w.anomalyhuntWant; for (let i = 0; want && i < 40 && !w.isDestroyed() && w.anomalyhuntWant === want; i++) { const now = w.getBounds(); if (Math.abs(now.width - want.width) <= 4 && Math.abs(now.height - want.height) <= 4) return; await new Promise((r) => setTimeout(r, 50)); } });
    if (shared) await win.evaluate((w: any, fit) => { const [width, height] = w.getSize(); w.setSize(Math.min(width, fit.width), Math.min(height, fit.height)); }, { width: Math.floor(area.width), height: Math.floor(area.height) });
    const to = fitInto(await win.evaluate((w: any) => w.getBounds()), area); if (to) { await win.evaluate((w: any, p) => w.setPosition(p.x, p.y), to); await this.pinned(win, [to.x, to.y]); }
  }
  /** ウィンドウを並べて表示する画面（sway・i3）では、浮かせて、管理役に頼まないと、動かせない */
  /** to があれば、そこへ置く。アプリの決めた位置に直す処理（ui/linux.cjs）が動いていれば、やめさせる */
  private async pinned(win: JSHandle<Electron.BrowserWindow>, to?: number[]) { if (OS === 'linux' && !this.options.headless && (process.env.SWAYSOCK || process.env.I3SOCK) && !this.adrift) await float({ xid: await win.evaluate(async (w, to) => { if (to) { (w as any).anomalyhuntWant = null; await (w as any).anomalyhuntAsked; /* 頼み終えていたものが、後から効かないように */ } return w.getNativeWindowHandle().readUInt32LE(); }, to), to }); }
  /** 見えているウィンドウと、手前に来た順番 */
  private async visible(): Promise<{ page: Page; order: number; id: number; title: string }[]> {
    const app = this.live();
    const at = new Map(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible()).map((w) => [w.id, [(globalThis as any).anomalyhuntOrder?.get(w.id) ?? 0, w.getTitle()]] as [number, [number, string]])).catch((e) => { this.live(); throw e; }));
    const out: { page: Page; order: number; id: number; title: string }[] = [];
    for (const page of app.windows()) {
      if (page.isClosed()) continue;
      if (!this.ids.has(page)) { const id = await app.browserWindow(page).then((h) => h.evaluate((w) => w.id)).catch(() => 0); if (id) this.ids.set(page, id); }
      const id = this.ids.get(page) ?? 0, k = at.get(id); if (k) out.push({ page, id, order: k[0], title: k[1] });
    }
    return out.sort((a, b) => a.id - b.id);
  }
  /** t.window で選んだウィンドウ。選んでいないか、閉じられたら、見えているもののうち、最後に開いたか、手前に来たもの。閉じる代わりに隠すアプリもあるので、開いた順だけでは決めない */
  protected async page(): Promise<Page> {
    for (const until = Date.now() + WINDOW_MS; ; await delay(100)) {
      if (this.chosen?.isClosed()) this.chosen = undefined;
      const all = await this.visible(); const best = this.chosen ? all.find((w) => w.page === this.chosen) : all.reduce<typeof all[0] | undefined>((a, b) => a && a.order > b.order ? a : b, undefined);
      if (best) {
        // 起動の画面に替わって出たウィンドウも、最初のウィンドウと同じように、見える位置に収める
        if (this.placed && !all.some((w) => w.page === this.placed)) { this.placed = undefined; await this.fit(best.page).catch((e) => { if (!best.page.isClosed()) throw e; }); }
        return best.page;
      }
      // 起動の画面からいつもの画面に替わるときなど、少しの間だけ1つもないことがある。判定は、制限時間まで待ち続ける
      if (Date.now() > until) throw new BusyError(this.chosen ? 't.window で選んだウィンドウが、画面に出ていません' : 'アプリのウィンドウが、画面に出ていません');
    }
  }
  private ids = new WeakMap<Page, number>();
  async useWindow(which?: { title?: string; url?: string; nth?: number }) {
    this.guard(); if (!which) { this.chosen = undefined; return 1; }
    const hits: Page[] = [];
    for (const { page, title } of await this.visible()) if ((which.title === undefined || title.includes(which.title) || (await page.title().catch(() => '')).includes(which.title)) && (which.url === undefined || page.url().includes(which.url))) hits.push(page);
    const picked = which.nth !== undefined ? hits.slice(which.nth, which.nth + 1) : hits; if (picked.length !== 1) return picked.length;
    this.chosen = picked[0]; await (await this.app!.browserWindow(picked[0])).evaluate((w) => { w.show(); w.focus(); }); return 1;
  }
  async bounds(): Promise<WindowBounds> { return (await this.app!.browserWindow(await this.page())).evaluate((w) => w.getBounds()); }
  async setBounds(want: Partial<WindowBounds>) { this.placed = undefined; /* 決めた位置を、後から動かさない */ const win = await this.app!.browserWindow(await this.page()), b = await win.evaluate((w, b) => { const to = { ...w.getBounds(), ...b }; w.setBounds(to); return to; }, want); await this.pinned(win, [b.x, b.y, b.width, b.height]); }
  async evaluateMain(fn: Function, arg: unknown) { return this.live().evaluate(fn as any, arg).catch((e) => { this.live(); throw e; }); }
  /** ウィンドウが開いた順と、手前に来た順を、アプリの側で数えます */
  private order() {
    return this.app!.evaluate(({ app, BrowserWindow }, { area, tile, hide }) => {
      const at = new Map<number, number>(); let n = 0; (globalThis as any).anomalyhuntOrder = at; const up = (w: { id: number }) => { at.set(w.id, ++n); };
      if (hide) { const off = (w: Electron.BrowserWindow) => { if (process.platform === 'linux') { w.setSkipTaskbar(true); w.setShape([{ x: 0, y: 0, width: 1, height: 1 }]); } else w.setOpacity(0); w.setIgnoreMouseEvents(true); }; BrowserWindow.getAllWindows().forEach(off); app.on('browser-window-created', (_e, w) => off(w)); }
      type Box = { x: number; y: number; width: number; height: number }; const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      /** ほかと重なっていれば、右隣か下の、空いている場所へ動かす。なければ、少しずらす */
      const settle = (w: Electron.BrowserWindow) => {
        if (w.isDestroyed() || w.isModal() || w.getParentWindow()) return; const me = w.getBounds(), others = BrowserWindow.getAllWindows().filter((o) => o !== w && o.isVisible()).map((o) => o.getBounds()); if (others.every((o) => apart(me, o))) return;
        const spots = others.flatMap((o) => [{ x: o.x + o.width, y: o.y }, { x: o.x, y: o.y + o.height }, { x: o.x - me.width, y: o.y }]); const last = others.at(-1)!;
        const free = spots.find((p) => { const b = { ...me, ...p }; return b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height && others.every((o) => apart(b, o)); }); const to = free ?? { x: last.x + 40, y: last.y + 40 };
        w.setPosition(Math.round(to.x), Math.round(to.y)); (globalThis as any).anomalyhuntPin?.(w, { ...me, x: Math.round(to.x), y: Math.round(to.y) });
      };
      /** 並べて表示する画面では、浮かせて、元の大きさに戻ってから決める */
      const later = (w: Electron.BrowserWindow) => { if ((globalThis as any).anomalyhuntPin) setTimeout(() => settle(w), 600); else settle(w); };
      if (tile) app.on('browser-window-created', (_e, w) => { setImmediate(() => { if (w.isDestroyed()) return; if (w.isVisible()) later(w); else w.once('show', () => later(w)); }); });
      for (const w of BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)) { up(w); w.on('show', () => up(w)); }
      const f = BrowserWindow.getFocusedWindow(); if (f) up(f);
      app.on('browser-window-created', (_e, w) => { up(w); w.on('show', () => up(w)); }); app.on('browser-window-focus', (_e, w) => up(w));
    }, { area: this.options.area, tile: !!this.target.tileWindows, hide: !!this.options.headless });
  }

  /** 保存先を、アプリに尋ねる。閉じるまで止まるダイアログの間は、答えない */
  private async answered<T>(work: Promise<T>, otherwise: T): Promise<T> {
    return withTimeout(work.catch(() => otherwise), STUCK_MS, 'アプリが答えないため、保存先を確かめられません').catch((e) => { throw new AbortError(`${messageOf(e)}。何も消さずに中止しました`, ['閉じるまで止まるダイアログが開いたままなら、項目の中で答えて、閉じてください'], 'safety'); });
  }
  async verifyIsolation() {
    if (this.home) return this.verifyHome();
    const used = await this.answered(this.app!.evaluate(({ app }) => [app.getPath('userData'), app.getPath('sessionData')]), []);
    const real = await Promise.all(used.map((p) => realpath(p).catch(() => p)));
    if (real.length !== 2 || real.some((p) => p !== this.folder.dir)) throw new AbortError(`アプリが、テスト専用の保存先を使っていないため、何も消さずに中止しました。\n理由: 保存先が ${real.join('、') || '不明'} になっています`, ["アプリが app.setPath で保存先を決めている場合は、実行先に isolation: 'home' を書くと、ホームフォルダごと差し替えて動かせます", 'それでも同じ場所を使うときは、環境変数 ANOMALYHUNT があるときは変えないようにするなど、製品側の対応が要ります。利用者に相談してください'], 'safety');
  }
  /** アプリが使う場所が、すべてテスト専用のホームの中にあるか。普段の保存場所が書き換わっていないか */
  private async verifyHome() {
    const used = await this.answered(this.app!.evaluate(({ app }, places) => [...places.flatMap((k) => { try { return [[k, app.getPath(k as 'home')]]; } catch { return []; } }), ['os.homedir()', process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] ?? '']], PLACES), [] as string[][]);
    if (!['home', 'userData', 'sessionData'].every((k) => used.some(([n]) => n === k))) throw this.refuse('アプリが使う場所を確かめられません');
    for (const [k, p] of used) { const at = await real(p); if (at !== this.folder.dir && !at.startsWith(this.folder.dir + path.sep)) throw this.refuse(`${k} が、テスト専用のフォルダの外（${p}）を指しています`); }
    await this.untouched();
    // アプリが自分で名前を付け替えることもある。「Electron」は、開発中のほかのアプリと共通なので見張らない
    const own = await this.answered(this.app!.evaluate(({ app }) => [app.getName(), app.getPath('userData').split(/[\\/]/).pop() ?? '']), []);
    await this.usual!.add(own.filter((n) => n !== 'Electron')).catch((e) => { throw this.refuse(messageOf(e)); });
  }
  private refuse(why: string) { return new AbortError(`アプリが、テスト専用のホームフォルダだけを使っていると確認できないため、何も消さずに中止しました。\n理由: ${why}`, ['普段のアプリを開いたままなら、閉じてから、もう一度実行してください', '保存先を絶対パスで決めているアプリは、環境変数などでテスト専用の場所へ変えられるようにしてください'], 'safety'); }
  /** 普段のデータの場所が書き換わったことを、もう伝えたか */
  private told = false;
  async untouched() { const p = await this.usual?.touched().catch((e) => { throw this.refuse(messageOf(e)); }); if (p) { this.told = true; throw this.refuse(`普段のデータの場所が書き換わりました（${p}）`); } }
  /** 終わるときに書かれた分も、何かを消す前に確かめる */
  async halt() { await this.stop(); await this.untouched(); }
  private async stop() {
    // 控えたダイアログの文に、伏せたい値が入っていることがある。残さない
    process.off('exit', this.kill); const app = this.app; this.app = undefined; if (!app) return;
    const p = this.proc!; await Promise.race([app.close().catch(() => {}), delay(4000)]);
    if (p.exitCode === null && p.signalCode === null) { p.kill('SIGKILL'); await Promise.race([new Promise((r) => p.once('exit', r)), delay(3000)]); }
    if (this.boxFile) for (const f of [this.boxFile, `${this.boxFile}.new`]) await rm(f, { force: true });
  }
  override async clearOwnData() { await this.folder.clear(); await this.furnish(); }
  protected async clearCookies() {}
  async restart() { await this.halt(); await this.startWith(this.start, this.launchOptions, false); }

  /** OS が描いたダイアログと、開いているメニュー。開いている間は、画面の中を押せない */
  private async dialogs(complete = false): Promise<UiNode[]> {
    this.live(); const out: UiNode[] = []; const go = (n: UiNode) => { if (n.role === 'dialog' || (n.role === 'menu' && solid(n))) out.push(n); else n.children.forEach(go); };
    (await this.helper!.call<UiNode[]>('tree', { pid: this.pid, skipWeb: true, complete, ...(OS === 'macos' || this.options.headless ? {} : { area: areaOf(this.options.area) }) })).filter((r) => r.role !== 'menubar').forEach(go); return OS === 'linux' ? [...out, ...await this.boxes(complete)] : out;
  }
  private boxFile = ''; /** 求め終えたボタンの場所。求めるたびに、カーソルが動く */ private places = new Map<string, UiNode['rect'][]>();
  /** Linux の、部品として読めないダイアログ。中身はアプリから、場所はウィンドウから分かる */
  private async boxes(complete: boolean): Promise<UiNode[]> {
    // 伏せる値が映っていないかを調べるときは、読めなければ失敗にする
    const open: Box[] = await readFile(this.boxFile, 'utf8').then((t) => JSON.parse(t)).catch((e) => { if (complete) throw e; return []; }); if (!open.length) return [];
    if (this.adrift || complete) {
      // 場所は分からないか、要らないので、見分けるためだけの位置を付ける。押すときは、アプリの中で答える
      const line = (role: string, name: string, i: number, more = {}): UiNode => ({ role, name, id: '', rect: [0, i * 30, 300, 30], enabled: true, children: [], ...more });
      return (complete ? open : open.slice(-1)).map((box) => ({ ...line('dialog', box.title || box.texts[0] || '', 0), rect: [0, 0, 300, 30 * (box.texts.length + box.buttons.length)], children: [...box.texts.map((t, i) => line('text', t, i)), ...box.buttons.map((b, i) => line('button', menuName(b), box.texts.length + i, { pick: [box.id, i] }))] }));
    }
    const windows = (await this.helper!.call<{ id: number; rect: UiNode['rect']; dialog: boolean }[]>('windows', { pid: this.pid })).filter((w) => w.dialog), box = open.at(-1)!, w = windows[0]; if (!w) return [];
    const key = JSON.stringify([w.id, w.rect, box.id]); let at = this.places.get(key);
    if (!at) { at = await this.helper!.call<UiNode['rect'][]>('buttons', { pid: this.pid, window: w.id, count: box.buttons.length }); this.places.set(key, at); }
    const [x, y, width] = w.rect, top = Math.min(...at.map((r) => r[1])), tall = Math.max(10, (top - y) / Math.max(1, box.texts.length));
    return [{ role: 'dialog', name: box.title || box.texts[0] || '', id: '', rect: w.rect, enabled: true, children: [
      ...box.texts.map((name, i): UiNode => ({ role: 'text', name, id: '', rect: [x, y + tall * i, width, tall], enabled: true, children: [] })),
      ...box.buttons.map((name, i): UiNode => ({ role: 'button', name: menuName(name), id: '', rect: at[i], enabled: true, children: [] })),
    ] }];
  }
  /** Electron は、ページの alert と confirm を OS のダイアログで出す。Playwright から答えるだけでは画面に残り、後の操作をふさぐので、そのボタンを押して答える */
  protected override async closeDialog(d: Dialog, answer: boolean | string) {
    const within = (n: UiNode): UiNode[] => [n, ...n.children.flatMap(within)]; const message = d.message().trim().split('\n')[0];
    const find = async () => (await this.dialogs().catch(() => [])).map(within).find((all) => all.some((n) => n.role === 'button' && menuName(n.name) === 'OK') && (!message || all.some((n) => `${n.name ?? ''}${n.value ?? ''}`.includes(message))));
    for (let i = 0, pressed = false; i < 30; i++) {
      const all = await find(); if (pressed && !all) return;
      const button = all && (all.find((n) => n.role === 'button' && (answer === false ? ['Cancel', 'キャンセル'] : ['OK']).includes(menuName(n.name))) ?? all.find((n) => n.role === 'button')); if (button) { const [x, y, w, h] = button.rect, { pick } = button as UiNode & { pick?: [number, number] }; await (pick ? this.pick(pick) : button.path ? this.helper!.call('action', { pid: this.pid, path: button.path }) : this.helper!.call('tap', { pid: this.pid, x: x + w / 2, y: y + h / 2 })).catch(() => {}); pressed = true; }
      await delay(100);
    }
    await super.closeDialog(d, answer);
  }
  override async find(target: SurfaceTarget): Promise<Found[]> {
    const open = await this.dialogs();
    if (open.length) { const hit = 'css' in target || 'frame' in target ? [] : findInTree(open, target); if (hit.length) return hit.map((f) => ({ ...f, offscreen: false })); /* OS のメニューは、ウィンドウの外にも出る。見えていない場所は、押す直前に操作役が断る */ }
    const found = await super.find(target);
    return open.length ? found.map((f) => ({ ...f, coveredBy: f.coveredBy ?? (open.some((n) => n.role === 'dialog') ? 'OS のダイアログ' : '開いているメニュー') })) : found;
  }
  override async shows(texts: string[]) {
    // 答えないときも、映っているとみなす
    const all = async () => { for (const p of this.app!.windows()) if (await p.evaluate(`(${inPage})(...${JSON.stringify(['shows', null, texts])})`)) return true; return showsInTree(await this.dialogs(true), texts); };
    return withTimeout(all(), MENU_BUSY_MS, '').catch(() => true);
  }
  override async tap({ x, y }: Point, signal?: AbortSignal, found?: Found) {
    this.placed = undefined; // 操作を始めたら、ウィンドウが替わっても、アプリの決めた位置のままにする
    if (!isNative(found)) return super.tap({ x, y }, signal);
    if (signal?.aborted) throw new StopError(); const { pick, path: at } = (found as TreeFound).node as UiNode & { pick?: [number, number] };
    if (pick) return this.pick(pick);
    if (this.adrift && at) { await this.helper!.call('action', { pid: this.pid, path: at }); return; }
    await this.helper!.call('tap', { pid: this.pid, x, y });
    // メニューで選んだことは、少し遅れて届く。その間にアプリへ尋ねない
    if ((found as TreeFound).node.role === 'menuitem') await delay(MENU_GAP_MS);
  }
  /** 本物のマウスが届かない画面で、開いているダイアログに答える */
  private async pick(at: [number, number]) {
    const ok = await withTimeout(this.live().evaluate((_e, { at: [id, i], until }) => Date.now() <= until && (globalThis as any).anomalyhuntPick(id, i) as boolean, { at, until: Date.now() + MENU_BUSY_MS }), MENU_BUSY_MS + LATE_MS, '').catch(() => false);
    if (!ok) throw new CheckError('この画面では、閉じるまで止まるダイアログ（showMessageBoxSync など）のボタンを押せません（XWayland が動いていないため）。X11 か、XWayland のある画面で実行してください');
  }
  /** 本物のキーボードが届かない画面で、キーを押す。ページが受け取らなければ、メニューのショートカットとして扱う */
  private async pressInside(key: string, modifiers: string[]) {
    const page = await this.page(), all = modifiers.map((m) => m === 'ControlOrMeta' ? 'Control' : m), id = this.ids.get(page) ?? 0;
    await page.evaluate(() => { (window as any).anomalyhuntKey = true; addEventListener('keydown', (e) => { if (!['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) setTimeout(() => { (window as any).anomalyhuntKey = !e.defaultPrevented; }, 0); }); }).catch(() => {});
    await mayClose(page, () => page.keyboard.press([...all, key].join('+'))); await delay(50); if (!all.length || !await page.evaluate(() => (window as any).anomalyhuntKey).catch(() => false)) return;
    await this.live().evaluate(({ Menu, BrowserWindow }, { want, id }) => {
      const plain = (s: string) => s.split('+').map((k) => k.toLowerCase()).map((k) => /^(commandorcontrol|cmdorctrl|ctrl)$/.test(k) ? 'control' : k === 'option' ? 'alt' : /^(super|command|cmd)$/.test(k) ? 'meta' : k).sort().join('+');
      // コピーや貼り付けなど、役割の決まった項目は、ページがもう済ませている
      const find = (items?: Electron.MenuItem[]): Electron.MenuItem | undefined => { for (const i of items ?? []) { if (i.accelerator && !i.role && i.enabled && plain(String(i.accelerator)) === plain(want)) return i; const h = find(i.submenu?.items); if (h) return h; } };
      const hit = find(Menu.getApplicationMenu()?.items), w = BrowserWindow.fromId(id) ?? undefined; if (hit) setTimeout(() => (hit as any).click({ triggeredByAccelerator: true }, w, w?.webContents), 0);
    }, { want: [...all, key].join('+'), id });
  }
  override async doubleTap(p: Point, found?: Found) { if (isNative(found)) await this.helper!.call('tap', { pid: this.pid, ...p, clicks: 2 }); else await super.doubleTap(p); }
  /** 画面の拡大を含まない位置を、操作役の使う、本当の画素の位置に直す */
  private async toPixels(p: Point): Promise<Point> {
    if (OS === 'macos') return p;
    return this.live().evaluate(({ screen }, { x, y }) => { const at = { x: Math.round(x), y: Math.round(y) }; if (process.platform === 'win32') return screen.dipToScreenPoint(at); const k = screen.getPrimaryDisplay().scaleFactor; return { x: at.x * k, y: at.y * k }; }, { x: p.x, y: p.y });
  }
  /** OS のメニューは、本物のカーソルの位置に開く。開くまでの間だけ、押す場所へ移しておく */
  override async rightClick(p: Point) {
    const seen = this.options.headless || this.adrift ? null : await this.toScreen({ ...p, width: 0, height: 0 }), at = seen && await this.toPixels(seen); const was = at && await this.helper!.call<[number, number]>('cursor', { pid: this.pid, x: at.x, y: at.y });
    try { await super.rightClick(p); await delay(400); } finally { if (was) await this.helper!.call('cursor', { pid: this.pid, x: was[0], y: was[1] }).catch(() => {}); }
  }
  /** OS のダイアログの入力欄には、画面の中のキー入力は届かない */
  override async clearFocused(found?: Found) {
    this.inDialog = isNative(found); this.field = this.inDialog ? (found as TreeFound).node.path : undefined; this.fresh = true; if (!this.inDialog) return super.clearFocused();
    if (found?.secret || found?.value) { await this.helper!.call('clear', { pid: this.pid, path: this.field }); this.fresh = false; }
  }
  /** OS のダイアログの欄にカーソルがあるかは、ページからは分からない */
  override async focused() { this.inDialog = (await this.dialogs()).some((d) => d.role === 'dialog'); return this.inDialog ? null : super.focused(); }
  async type(text: string) { if (this.inDialog) { const fresh = this.fresh; this.fresh = false; await this.helper!.call('type', { pid: this.pid, text, path: this.field, fresh }); } else await (await this.page()).keyboard.type(text); }
  async key(key: string, modifiers: string[]) {
    this.live(); this.placed = undefined;
    if (this.adrift) return this.pressInside(key, modifiers);
    // アプリのメニューに割り当てたショートカットは、OS からのキー入力でないと届かない
    if (modifiers.length || (await this.dialogs()).length) { await this.helper!.call('activate', { pid: this.pid }); await this.helper!.call('key', { pid: this.pid, key, modifiers }); } else { const page = await this.page(); await mayClose(page, () => page.keyboard.press(key)); }
  }
  async menu(names: string[]) {
    const app = this.live(); this.placed = undefined;
    if (OS !== 'macos' && (this.options.headless || this.adrift || !await withTimeout(this.hasMenuBar(), MENU_BUSY_MS, 'アプリが答えないため、メニューを選べません。閉じるまで止まるダイアログが開いていないかを確かめてください').catch((e) => { throw new CheckError(messageOf(e)); }))) return this.chooseInside(names);
    // 画面を出さない実行では、作業のじゃまをしないように、メニューバーを持たないアプリとして動かしている。選ぶ間だけ、ふつうのアプリに戻す（setActivationPolicy では、1回目にメニューが並ばない）
    const bar = (on: boolean) => this.options.headless && !this.target.path ? app.evaluate(async ({ app }, on) => { if (on) await app.dock?.show(); else app.dock?.hide(); }, on) : undefined;
    // 閉じるまで止まるダイアログが開いていると、アプリは答えない
    const soon = <T>(work: Promise<T> | undefined) => withTimeout(Promise.resolve(work), 5000, 'アプリが答えないため、メニューを選べません。閉じるまで止まるダイアログが開いていないかを確かめてください').catch((e) => { throw new CheckError(messageOf(e)); });
    const opened = async () => (await this.dialogs().catch(() => [])).filter((d) => d.role === 'dialog').length;
    try {
      await soon(bar(true)); const before = await opened(), watched = await soon(app.evaluate(watchMenu, names)); const heard = watched && app.evaluate(() => (globalThis as any).anomalyhuntMenu.heard as Promise<boolean>).catch(() => true); // 選んだことで、アプリが終わることもある
      const off = () => withTimeout(app.evaluate(() => (globalThis as any).anomalyhuntMenu.off() as boolean), MENU_BUSY_MS, '').catch(() => undefined);
      try { await this.helper!.menu(this.pid, names); } catch (e) { if (watched) await off(); throw e; }
      if (!heard) { await delay(MENU_GAP_MS); return; }
      let done = false; void heard.then(() => { done = true; });
      for (const from = Date.now(); !done && this.running; await delay(50)) {
        // 閉じるまで答えないダイアログを開くと、知らせは後になる。開いたのだから、届いている
        if (Date.now() - from > 600 && await opened() > before) return;
        if (Date.now() - from > MENU_MS) { const reached = await off(); if (reached || !this.running) return; throw new CheckError(`メニュー「${names.join(' > ')}」を選びましたが、アプリに${reached === false ? '届きませんでした' : '届いたかを確かめられません（アプリが答えません）'}`); }
      }
    } finally { /* 閉じるまで止まるダイアログが開いていると、すぐには答えない */ void bar(false)?.catch(() => {}); }
  }
  /** 手前のウィンドウに、メニューバーが出ているか。Windows と Linux では、隠しているアプリがある */
  private async hasMenuBar() { return (await this.app!.browserWindow(await this.page())).evaluate((w: Electron.BrowserWindow) => w.isMenuBarVisible() && !w.isFullScreen()).catch(() => false) as Promise<boolean>; }
  /** 見えるメニューバーがないときは、アプリの中から、その項目を選んだことにする */
  private async chooseInside(names: string[]) {
    const busy = 'アプリが答えないため、メニューを選べません。閉じるまで止まるダイアログが開いていないかを確かめてください', soon = <T>(work: Promise<T>) => withTimeout(work, MENU_BUSY_MS + LATE_MS, busy).catch((e) => { throw new CheckError(messageOf(e)); });
    const id = this.ids.get(await soon(this.page())) ?? 0;
    const why = await soon(this.live().evaluate(({ Menu, BrowserWindow }, { names, id, until }) => {
      if (Date.now() > until) return null;
      const plain = (s?: string) => (s ?? '').replace(/[（(]&?[A-Za-z0-9][)）]/, '').replace(/&(.)/g, '$1').replace(/[….]+$/, '').trim(); let list = Menu.getApplicationMenu()?.items, hit: any;
      for (const n of names) { hit = list?.find((i) => i.visible !== false && plain(i.label) === plain(n)); if (!hit) return 'が見つかりません'; if (!hit.enabled) return 'は、いまは選べません'; list = hit.submenu?.items; }
      // 選んだ中で、閉じるまで止まるダイアログを開くことがある。答えを待たせない
      const w = BrowserWindow.fromId(id) ?? undefined; setTimeout(() => hit.click({ triggeredByAccelerator: false }, w, w?.webContents), 0); return '';
    }, { names, id, until: Date.now() + MENU_BUSY_MS })); if (why === null) throw new CheckError(busy);
    if (why) throw new CheckError(`メニュー「${names.join(' > ')}」${why}`); await delay(MENU_GAP_MS);
  }
  async open(url: string) { if (!/^[a-z][\w+.-]*:/i.test(url)) throw new CheckError('この実行先は開発サーバーを使わないので、start と t.open でページを指定できません。画面の操作で進んでください'); await (await this.page()).goto(url, { waitUntil: 'load', timeout: 30_000 }); }
  async back() { await (await this.page()).goBack({ waitUntil: 'load' }); }
  async reload() { await (await this.page()).reload({ waitUntil: 'load' }); }
  async toScreen(rect: Rect, found?: Found) {
    if (this.adrift) return null;
    if (isNative(found)) return inPixels(rect);
    const b = await (await this.app!.browserWindow(await this.page())).evaluate((w: any) => w.isMinimized() ? null : w.getContentBounds()) as Rect | null;
    return b && { x: b.x + rect.x, y: b.y + rect.y, width: rect.width, height: rect.height };
  }
  async screenshot() {
    if ((await this.dialogs()).length) { const [w] = await this.helper!.call<{ id: number }[]>('windows', { pid: this.pid }); if (w) return captureWindowPng(w.id).catch((e) => { throw new Error(`OS のダイアログが開いている間の画像には、「画面収録」の権限が要ります（${messageOf(e)}）`); });
      return withTimeout(this.page().then((p) => p.screenshot()), MENU_BUSY_MS, 'ダイアログが開いていて、アプリが答えないため、画像を残せません'); }
    return (await this.page()).screenshot();
  }
  async alive() { return this.running && this.app!.windows().length > 0 && !!this.helper?.alive; }
  async close(): Promise<string | void> {
    try { await this.stop(); } finally { this.helper?.close(); }
    // もう中止はできないので、知らせるだけにする
    if (!this.told) return this.untouched().then(() => undefined, messageOf);
  }
}
