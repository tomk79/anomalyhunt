import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MacAppTarget, Rect, WindowBounds } from '../types.js';
import { fitInto } from '../core/area.js';
import { AbortError, CheckError, delay, messageOf } from '../core/errors.js';
import { testFolder, type TestFolder } from '../core/storage.js';
import { canCaptureScreen, captureWindowPng, run } from '../platform/mac.js';
import { UsualData } from '../platform/snapshot.js';
import { MacHelper } from '../platform/mac-helper.js';
import { NativeSurface } from './native-surface.js';
import type { AppStart, Found, Point, SurfaceTarget } from './surface.js';
import { showsInTree, webDialog, type TreeFound, type UiNode } from './tree.js';

const plist = async (file: string, key: string) => (await run('plutil', ['-extract', key, 'raw', '-o', '-', file])).stdout.trim();

/** macOS のアプリ（Tauri など）。ホームフォルダをテスト専用のものに差し替えて起動します。 */
export class MacAppSurface extends NativeSurface {
  readonly view = 'mac-app';
  private helper?: MacHelper; private child?: ChildProcess; private folder!: TestFolder;
  private exe = ''; private bundleId = ''; private appName = ''; private usual?: UsualData; private told = false; private log = '';
  private kill = () => { this.child?.kill('SIGKILL'); };
  constructor(private target: MacAppTarget, private name: string, private dir: string) { super(); }
  get appDir() { return this.folder?.dir; }

  async preflight() {
    (await MacHelper.open(this.dir)).close();
    if (!await canCaptureScreen()) throw new AbortError('「画面収録」の権限が必要です（「異変！」を押したときに、アプリの画面を残すため）', ['設定場所: システム設定 > プライバシーとセキュリティ > 画面収録とシステムオーディオ録音', 'このコマンドを実行しているターミナル（またはエディタ）を許可し、開き直してください'], 'preflight');
  }
  async launch(options: AppStart) {
    this.options = options;
    const app = path.resolve(this.dir, this.target.path); const info = path.join(app, 'Contents', 'Info.plist');
    this.bundleId = await plist(info, 'CFBundleIdentifier').catch(() => { throw new AbortError(`アプリがありません: ${app}`, ['targets の path と build を確かめてください']); });
    this.exe = path.join(app, 'Contents', 'MacOS', await plist(info, 'CFBundleExecutable')); this.appName = path.basename(app, '.app');
    const { stdout } = await run('codesign', ['-d', '--entitlements', '-', '--xml', app]).catch(() => ({ stdout: '' }));
    if (/com\.apple\.security\.app-sandbox<\/key>\s*<true/.test(stdout)) throw new AbortError('App Sandbox が有効なアプリは、普段のデータと保存先を分けられないため、中止しました', ['App Sandbox を外した、テスト用のビルドを指定してください'], 'safety');
    this.folder = await testFolder(this.dir, `app-${this.name}`);
    this.helper = await MacHelper.open(this.dir);
    await this.begin('/', options.launch);
  }
  private refuse(why: string) { return new AbortError(`アプリが、テスト専用の場所だけを使っていると確認できないため、何も消さずに中止しました。\n理由: ${why}`, ['普段のアプリを開いたままなら、閉じてから、もう一度実行してください', '保存先を自分で決めているアプリは、環境変数などでテスト専用の場所へ変えられるようにしてください', 'テスト用に、別の識別子（CFBundleIdentifier）でビルドする方法もあります'], 'safety'); }
  /** 最初の起動の前から、普段のデータが変わっていないか */
  private async untouched() { const p = await this.usual?.touched().catch((e) => { throw this.refuse(messageOf(e)); }); if (p) { this.told = true; throw this.refuse(`普段のデータの場所が書き換わりました（${p}）`); } }
  protected async startApp(start: string) {
    if (start !== '/') throw new CheckError('macOS のアプリでは、start に「/」以外を書けません');
    await (this.usual ??= new UsualData([this.bundleId, this.appName])).remember().catch((e) => { throw this.refuse(messageOf(e)); }); this.log = '';
    const home = this.folder.dir;
    this.child = spawn(this.exe, this.launchOptions?.args ?? this.target.args ?? [], { cwd: this.dir, env: { ...this.envFor(this.target.env, process.env), HOME: home, CFFIXED_USER_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [this.child.stdout!, this.child.stderr!]) s.on('data', (d) => { this.log = (this.log + d).slice(-2000); });
    this.child.on('error', () => {}); process.once('exit', this.kill);
    for (let i = 0; i < 150; i++) {
      if (!this.running) throw new AbortError('アプリが起動せずに終わりました', [this.log.trim()]);
      // 開き直したときは動かさない。アプリが、前の位置に戻すかどうかを確かめられるようにするため
      // ウィンドウが出るまでは、位置を尋ねると断られる
      if (await this.ask<unknown>('bounds').then(() => this.ask('activate')).then(() => true, () => false)) {
        if (!this.placed && !this.target.keepWindowPosition) await this.settleWindow();
        this.placed = true; return;
      }
      await delay(200);
    }
  }
  /** 並べるときは縮める。アプリが中央に置いたり、前の位置に戻したりした結果を残し、操作パネルの下や画面の外にはみ出すときだけ寄せる。大きさは、並べるとき以外は変えない。製品の見た目が変わるため */
  private async settleWindow() {
    const { area, shared } = this.options;
    // 起動の画面からいつもの画面に替わるなど、手前のウィンドウが入れ替わったり、一時的になくなったりしたら、待って調べ直す。別のウィンドウを動かさないため
    const passing = (e: unknown) => ['SWITCHED', 'アプリのウィンドウがありません'].includes(messageOf(e));
    for (let i = 0; ; i++) {
      try {
        const b = await this.bounds(), size = shared ? { width: Math.min(b.width, area.width), height: Math.min(b.height, area.height) } : { width: b.width, height: b.height };
        const to = fitInto({ ...b, ...size }, area) ?? b; if (size.width === b.width && size.height === b.height && to.x === b.x && to.y === b.y) return;
        await this.ask('bounds', { set: { ...size, x: to.x, y: to.y }, expect: [b.x, b.y, b.width, b.height] }); await delay(200); return;
      } catch (e) {
        if (!passing(e)) throw e;
        if (i >= 25) throw new AbortError('アプリの手前のウィンドウが入れ替わり続け、置き場所を決められませんでした', ['実行先に keepWindowPosition: true を書くと、動かさずに進みます']);
        await delay(200);
      }
    }
  }
  /** 一度、置き場所を決めたか。項目の始めに決め直す */
  private placed = false;
  private get running() { return !!this.child?.pid && this.child.exitCode === null && this.child.signalCode === null; }
  async verifyIsolation() {
    if (!this.running) throw this.refuse('アプリが動いていません');
    await this.untouched();
    const { stdout } = await run('lsof', ['-nP', '-w', '-p', String(this.child!.pid), '-Fn']).catch((e) => ({ stdout: String(e.stdout ?? '') }));
    const files = stdout.split('\n').filter((l) => l.startsWith('n/')).map((l) => l.slice(1)); if (!files.length) throw this.refuse('アプリが開いているファイルを確かめられません');
    const usual = path.join(os.homedir(), 'Library'); const open = files.find((f) => f.startsWith(`${usual}/`) && !f.startsWith(this.folder.dir) && (f.includes(this.bundleId) || f.includes(`/${this.appName}/`)));
    if (open) throw this.refuse(`普段のデータを開いています（${open}）`);
  }
  protected override async leave() { if (this.running && await this.ask<boolean>('quit').catch(() => false)) for (let i = 0; i < 30 && this.running; i++) await delay(100); }
  /** 終わるときに書かれた分も、何かを消す前に確かめる */
  async halt() { await this.stop(); await this.untouched(); }
  private async stop() {
    process.off('exit', this.kill); const c = this.child; if (!c || !this.running) return;
    c.kill('SIGTERM'); for (let i = 0; i < 30 && this.running; i++) await delay(100);
    if (this.running) { c.kill('SIGKILL'); for (let i = 0; i < 30 && this.running; i++) await delay(100); }
  }
  async clearOwnData() { await this.folder.clear(); this.placed = false; }

  private ask<T = any>(op: string, args: object = {}) { return this.helper!.call<T>(op, { pid: this.child!.pid, ...args }); }
  protected async tree(complete = false) {
    if (!this.running) throw new CheckError('アプリが終了しました');
    const roots = await this.ask<UiNode[]>('tree', { complete });
    // メニューバーは、開いている間だけ画面の一部として扱う
    return roots.filter((r) => r.role !== 'menubar' || r.children.some((c) => c.children.length));
  }
  /** ウェブの画面のスクロール区画は、部品として伝わらない。親からはみ出しているものは、その場所に本当に映っているかを尋ねる */
  protected override async seen(found: TreeFound[]) {
    if (found.length !== 1 || !found[0].outside || found[0].offscreen) return found;
    const [f] = found; const { clip, path } = f.outside!;
    if (await this.shown(f, path?.length)) return found;
    return [{ ...f, inView: false, offscreen: true, clips: [...f.clips, clip] }];
  }
  private shown({ node, rect: { x, y, width, height } }: TreeFound, above?: number) { return this.ask<boolean>('shown', { x: x + width / 2, y: y + height / 2, path: node.path, above }); }
  /** 開いたメニューや吹き出しは、ウィンドウの外に出ていても見えている。位置だけでは決めずに尋ねる */
  override async find(target: SurfaceTarget) {
    const found = await super.find(target); const [f] = found;
    return found.length === 1 && f.offscreen && await this.shown(f) ? [{ ...f, offscreen: false }] : found;
  }
  /** 読み残しがあるか、ウィンドウが1つも読めないか、ウェブのダイアログの後ろを読めなければ、映っているとみなす */
  override async shows(texts: string[]) { try { const roots = await this.tree(true); return !roots.some((r) => r.role !== 'menubar') || webDialog(roots) || showsInTree(roots, texts); } catch { return true; } }
  async tap(p: { x: number; y: number }, signal?: AbortSignal) { this.notYet(signal); await this.ask('tap', p); }
  async front() { await this.ask('activate'); await delay(300); }
  async hover(p: Point) { await this.ask('hover', p); }
  async rightClick(p: Point) { await this.ask('tap', { ...p, right: true }); }
  async doubleTap(p: Point) { await this.ask('tap', { ...p, clicks: 2 }); }
  async trace(points: Point[], fast = false) { await this.ask('path', { points: points.map((p) => [p.x, p.y]), fast }); }
  async bounds(): Promise<WindowBounds> { const [x, y, width, height] = await this.ask<number[]>('bounds'); return { x, y, width, height }; }
  async setBounds(b: Partial<WindowBounds>) { await this.ask('bounds', { set: { ...await this.bounds(), ...b } }); await delay(200); }
  async longPress(p: { x: number; y: number }, seconds: number) { await this.ask('press', { ...p, seconds }); }
  async drag(from: { x: number; y: number }, to: { x: number; y: number }) { await this.ask('drag', { ...from, toX: to.x, toY: to.y }); }
  protected async scroll(from: { x: number; y: number }, to: { x: number; y: number }) { await this.ask('scroll', { x: from.x, y: from.y, dx: to.x - from.x, dy: to.y - from.y }); }
  async type(text: string) { await this.ask('type', { text }); }
  async key(key: string, modifiers: string[]) { await this.ask('key', { key, modifiers }); }
  async menu(names: string[]) { await this.helper!.menu(this.child!.pid!, names); }
  async clearFocused(found?: Found) { if (!found?.secret && !(found as TreeFound | undefined)?.value) return; await this.ask('clear'); }
  async open(): Promise<void> { throw new CheckError('macOS のアプリでは t.open を使えません。画面の操作で進んでください'); }
  async toScreen(rect: Rect) { return rect; }
  async screenshot() { const [w] = await this.ask<{ id: number }[]>('windows'); if (!w) throw new Error('アプリのウィンドウがありません'); return captureWindowPng(w.id); }
  async alive() { return this.running && !!this.helper?.alive; }
  async close(): Promise<string | void> {
    await this.stop(); this.helper?.close();
    // もう中止はできないので、知らせるだけにする
    if (!this.told) return this.untouched().then(() => undefined, messageOf);
  }
}
/** .app の中の実行ファイル */
export async function executableOf(app: string): Promise<string> {
  if (!app.endsWith('.app')) return app;
  await readFile(path.join(app, 'Contents', 'Info.plist')).catch(() => { throw new AbortError(`アプリがありません: ${app}`, ['targets の path と build を確かめてください']); });
  return path.join(app, 'Contents', 'MacOS', await plist(path.join(app, 'Contents', 'Info.plist'), 'CFBundleExecutable'));
}
/** .app の識別子と名前 */
export async function appInfo(app: string) {
  const info = path.join(app, 'Contents', 'Info.plist'); const id = await plist(info, 'CFBundleIdentifier').catch(() => { throw new AbortError(`アプリがありません: ${app}`, ['targets の path と build を確かめてください']); });
  return { id, name: path.basename(app, '.app') };
}
