import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import type { ElectronTarget, Rect } from '../types.js';
import { AbortError, BusyError, CheckError, StopError, delay, messageOf } from '../core/errors.js';
import { testFolder, type TestFolder } from '../core/storage.js';
import { captureWindowPng } from '../platform/mac.js';
import { MacHelper } from '../platform/mac-helper.js';
import { inPage } from './in-page.js';
import { executableOf } from './mac-app.js';
import type { AppStart, Found, SurfaceTarget } from './surface.js';
import { findInTree, showsInTree, type TreeFound, type UiNode } from './tree.js';
import { WebSurface } from './web-surface.js';

/** Electron のアプリ。画面の中はウェブと同じように、OS のダイアログとメニューは macOS の操作役で扱います。 */
export class ElectronSurface extends WebSurface {
  readonly view = 'electron';
  private app?: ElectronApplication; private helper?: MacHelper; private folder!: TestFolder; private options!: AppStart; private pid = 0;
  private unsupported?: string; private inDialog = false; private start = '/';
  private kill = () => { try { this.app?.process().kill('SIGKILL'); } catch { /* すでに終わっている */ } };
  constructor(private target: ElectronTarget, private name: string, private dir: string) { super(); }

  async preflight() { (await MacHelper.open(this.dir)).close(); }
  async launch(options: AppStart) {
    this.options = options; this.appUrl = options.url;
    this.folder = await testFolder(this.dir, `app-${this.name}`);
    this.helper = await MacHelper.open(this.dir);
    await this.begin('/');
  }
  async begin(start: string) {
    this.start = start; this.unsupported = undefined;
    const { entry, path: packaged, args = [] } = this.target;
    let executablePath: string;
    if (packaged) executablePath = await executableOf(path.resolve(this.dir, packaged));
    else try { executablePath = createRequire(path.join(this.dir, 'package.json'))('electron') as string; } catch (e) { throw new AbortError('このプロジェクトに Electron が見つかりません', ['npm install を済ませてください', messageOf(e).split('\n')[0]], 'preflight'); }
    const { ELECTRON_RUN_AS_NODE: _, ...env } = { ...process.env, ...this.options.env, ...this.target.env, ANOMALYHUNT: '1' } as Record<string, string>;
    try {
      this.app = await _electron.launch({ executablePath, args: [`--user-data-dir=${this.folder.dir}`, ...(packaged ? [] : [path.resolve(this.dir, entry ?? '.')]), ...args], cwd: this.dir, env, chromiumSandbox: true, colorScheme: null, timeout: 60_000 });
      process.once('exit', this.kill);
      this.pid = await this.app.evaluate(() => process.pid);
      this.app.on('window', (p) => this.watch(p)); this.app.windows().forEach((p) => this.watch(p));
      await this.order(); const first = await this.app.firstWindow({ timeout: 30_000 }); await first.waitForLoadState('load');
      // 準備ができてから表示するアプリがある。出てこなければ、最初のウィンドウを出す
      for (const until = Date.now() + 10_000; !await this.page().then(() => true, () => false); await delay(100)) if (Date.now() > until) { await (await this.app.browserWindow(first)).evaluate((w) => w.show()); break; }
      await (await this.page()).waitForLoadState('load');
    } catch (e) {
      await this.halt();
      throw new AbortError(`Electron のアプリを起動できませんでした（${messageOf(e).split('\n')[0]}）`, [...(packaged ? ['配布用のビルドで nodeCliInspect の fuse を無効にしていると、外から操作できません。fuse だけを有効にした、テスト用のビルドを指定してください'] : []), 'アプリを手で起動して、最初の画面が出るかを確かめてください']);
    }
    const { x, y } = this.options.area;
    await (await this.app.browserWindow(await this.page())).evaluate((w: any, at) => { w.setPosition(at.x, at.y); w.show(); w.focus(); }, { x: Math.round(x), y: Math.round(y) });
    if (start !== '/') await this.open(this.appUrl ? new URL(start, this.appUrl).href : start);
  }
  private watch(p: Page) { p.on('dialog', (d) => { if (d.type() === 'beforeunload') return void d.accept().catch(() => {}); this.unsupported = `画面の中の ${d.type()}「${d.message()}」が開きました（操作できないため、閉じました）`; void d.dismiss().catch(() => {}); }); }
  /** 表示されているウィンドウのうち、最後に開いたか、手前に来たもの。閉じる代わりに隠すアプリもあるので、開いた順だけでは決めない */
  private async page(): Promise<Page> {
    const app = this.app; if (!app) throw new CheckError('アプリが終了しました');
    const at = new Map(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible()).map((w) => [w.id, (globalThis as any).anomalyhuntOrder?.get(w.id) ?? 0] as [number, number])));
    let best: Page | undefined, most = -1;
    for (const p of app.windows()) {
      if (p.isClosed()) continue;
      if (!this.ids.has(p)) { const id = await app.browserWindow(p).then((h) => h.evaluate((w) => w.id)).catch(() => 0); if (id) this.ids.set(p, id); }
      const k = at.get(this.ids.get(p) ?? 0); if (k !== undefined && k > most) { most = k; best = p; }
    }
    if (!best) throw new CheckError('アプリのウィンドウが、画面に出ていません'); return best;
  }
  private ids = new WeakMap<Page, number>();
  /** ウィンドウが開いた順と、手前に来た順を、アプリの側で数えます */
  private order() {
    return this.app!.evaluate(({ app, BrowserWindow }) => {
      const at = new Map<number, number>(); let n = 0; (globalThis as any).anomalyhuntOrder = at; const up = (w: { id: number }) => { at.set(w.id, ++n); };
      for (const w of BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)) { up(w); w.on('show', () => up(w)); }
      const f = BrowserWindow.getFocusedWindow(); if (f) up(f);
      app.on('browser-window-created', (_e, w) => { up(w); w.on('show', () => up(w)); }); app.on('browser-window-focus', (_e, w) => up(w));
    });
  }
  private guard() { if (this.unsupported) { const m = this.unsupported; this.unsupported = undefined; throw new CheckError(m); } }

  async verifyIsolation() {
    const used = await this.app!.evaluate(({ app }) => [app.getPath('userData'), app.getPath('sessionData')]).catch(() => []);
    const real = await Promise.all(used.map((p) => realpath(p).catch(() => p)));
    if (real.length !== 2 || real.some((p) => p !== this.folder.dir)) throw new AbortError(`アプリが、テスト専用の保存先を使っていないため、何も消さずに中止しました。\n理由: 保存先が ${real.join('、') || '不明'} になっています`, ['アプリが app.setPath で保存先を決めている場合は、環境変数 ANOMALYHUNT があるときは変えないようにするなど、製品側の対応が要ります。利用者に相談してください'], 'safety');
  }
  async halt() {
    process.off('exit', this.kill); const app = this.app; this.app = undefined; if (!app) return;
    const p = app.process(); await Promise.race([app.close().catch(() => {}), delay(4000)]);
    if (p.exitCode === null && p.signalCode === null) { p.kill('SIGKILL'); await Promise.race([new Promise((r) => p.once('exit', r)), delay(3000)]); }
  }
  override async clearOwnData() { await this.folder.clear(); }
  protected async clearCookies() {}
  async restart() { await this.halt(); await this.begin(this.start); }

  /** OS が描いたダイアログ。開いている間は、画面の中を押せない */
  private async dialogs(complete = false): Promise<UiNode[]> {
    const out: UiNode[] = []; const go = (n: UiNode) => { if (n.role === 'dialog') out.push(n); else n.children.forEach(go); };
    (await this.helper!.call<UiNode[]>('tree', { pid: this.pid, skipWeb: true, complete })).filter((r) => r.role !== 'menubar').forEach(go); return out;
  }
  protected async runInPage(args: Parameters<typeof inPage>) {
    this.guard();
    return (await this.page()).evaluate(`(${inPage})(...${JSON.stringify(args)})`).catch((e) => { throw /context was destroyed|Cannot find context|has been closed/.test(messageOf(e)) ? new BusyError() : e; });
  }
  override async find(target: SurfaceTarget): Promise<Found[]> {
    const open = await this.dialogs();
    if (open.length) { const hit = 'css' in target ? [] : findInTree(open, target); if (hit.length) return hit.map((f) => ({ ...f, offscreen: false })); /* OS のメニューは、ウィンドウの外にも出る。見えていない場所は、押す直前に操作役が断る */ }
    const found = await super.find(target);
    return open.length ? found.map((f) => ({ ...f, coveredBy: f.coveredBy ?? 'OS のダイアログ' })) : found;
  }
  override async shows(texts: string[]) {
    try { for (const p of this.app!.windows()) if (await p.evaluate(`(${inPage})(...${JSON.stringify(['shows', null, texts])})`)) return true; return showsInTree(await this.dialogs(true), texts); } catch { return true; }
  }
  async tap({ x, y }: { x: number; y: number }, signal?: AbortSignal, found?: Found) {
    const node = (found as TreeFound | undefined)?.node;
    if (node) { if (signal?.aborted) throw new StopError(); await this.helper!.call('tap', { pid: this.pid, x, y }); return; }
    this.guard(); const page = await this.page(); await page.mouse.move(x, y, { steps: 12 });
    if (signal?.aborted) throw new StopError();
    await page.mouse.click(x, y, { delay: 60 });
  }
  async longPress({ x, y }: { x: number; y: number }, seconds: number) { const { mouse } = await this.page(); await mouse.move(x, y); await mouse.down(); await delay(seconds * 1000); await mouse.up(); }
  async drag(from: { x: number; y: number }, to: { x: number; y: number }) { const { mouse } = await this.page(); await mouse.move(from.x, from.y, { steps: 6 }); await mouse.down(); await mouse.move(to.x, to.y, { steps: 30 }); await mouse.up(); }
  /** OS のダイアログの入力欄には、画面の中のキー入力は届かない */
  override async clearFocused(found?: Found) {
    this.inDialog = !!(found as TreeFound | undefined)?.node; if (!this.inDialog) return super.clearFocused();
    if (found?.secret || found?.value) await this.helper!.call('clear', { pid: this.pid });
  }
  async type(text: string) { if (this.inDialog) await this.helper!.call('type', { pid: this.pid, text }); else await (await this.page()).keyboard.type(text); }
  async key(key: string, modifiers: string[]) {
    // アプリのメニューに割り当てたショートカットは、OS からのキー入力でないと届かない
    if (modifiers.length || (await this.dialogs()).length) { await this.helper!.call('activate', { pid: this.pid }); await this.helper!.call('key', { pid: this.pid, key, modifiers }); } else await (await this.page()).keyboard.press(key);
  }
  async menu(names: string[]) { await this.helper!.menu(this.pid, names); }
  async open(url: string) { if (!/^[a-z][\w+.-]*:/i.test(url)) throw new CheckError('この実行先は開発サーバーを使わないので、start と t.open でページを指定できません。画面の操作で進んでください'); await (await this.page()).goto(url, { waitUntil: 'load', timeout: 30_000 }); }
  async back() { await (await this.page()).goBack({ waitUntil: 'load' }); }
  async reload() { await (await this.page()).reload({ waitUntil: 'load' }); }
  async toScreen(rect: Rect, found?: Found) {
    if ((found as TreeFound | undefined)?.node) return rect;
    const b = await (await this.app!.browserWindow(await this.page())).evaluate((w: any) => w.isMinimized() ? null : w.getContentBounds()) as Rect | null;
    return b && { x: b.x + rect.x, y: b.y + rect.y, width: rect.width, height: rect.height };
  }
  async screenshot() {
    if ((await this.dialogs()).length) { const [w] = await this.helper!.call<{ id: number }[]>('windows', { pid: this.pid }); if (w) return captureWindowPng(w.id).catch((e) => { throw new Error(`OS のダイアログが開いている間の画像には、「画面収録」の権限が要ります（${messageOf(e)}）`); }); }
    return (await this.page()).screenshot();
  }
  async settle() { this.guard(); }
  async alive() { return !!this.app && this.app.windows().length > 0 && !!this.helper?.alive; }
  async close() { await this.halt(); this.helper?.close(); }
}
