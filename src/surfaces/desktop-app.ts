import { spawn, type ChildProcess } from 'node:child_process';
import type { Rect, WindowBounds } from '../types.js';
import { fitInto } from '../core/area.js';
import { AbortError, CheckError, delay, messageOf } from '../core/errors.js';
import { testFolder, type TestFolder } from '../core/storage.js';
import { areaOf, canCaptureScreen, captureWindowPng, inPixels, nativeArea, openHelper, permissionHints } from '../platform/desktop.js';
import { furnishHome } from '../platform/home.js';
import type { Helper } from '../platform/helper.js';
import { OS } from '../platform/os.js';
import { UsualData } from '../platform/snapshot.js';
import { NativeSurface } from './native-surface.js';
import type { AppStart, Found, Point, SurfaceTarget } from './surface.js';
import { showsInTree, webDialog, type TreeFound, type UiNode } from './tree.js';

/** 起動するもの */
export interface Program { exe: string; /** 普段のデータの場所に付く名前（識別子とアプリの名前） */ names: string[] }
interface DesktopTarget { path: string; args?: string[]; env?: Record<string, string>; keepWindowPosition?: boolean }
/** PC のアプリに共通の部分。ホームフォルダをテスト専用のものに差し替えて起動し、画面を操作役で読み、押します。 */
export abstract class DesktopAppSurface<T extends DesktopTarget = DesktopTarget> extends NativeSurface {
  protected helper?: Helper; protected child?: ChildProcess; protected folder!: TestFolder; protected program!: Program;
  private usual?: UsualData; private told = false; private log = '';
  private kill = () => { this.child?.kill('SIGKILL'); };
  constructor(protected target: T, private name: string, protected dir: string) { super(); }
  /** 人に見せる呼び名。例: macOS のアプリ */
  protected abstract readonly title: string;
  /** 別の識別子でビルドする方法など、分けられないときの直し方 */
  protected abstract readonly separate: string[];
  /** アプリを確かめ、起動するものを答えます。分けて動かせないアプリは、ここで断ります */
  protected abstract locate(): Promise<Program>;
  /** 普段の環境に重ねる環境変数。undefined を書いたものは渡しません */
  protected abstract surroundings(home: string): Promise<Record<string, string | undefined>>;
  /** 普段のデータを開いていないかを確かめ、開いていれば、その場所を返します。確かめられなければ、例外を出します */
  protected abstract opened(names: string[]): Promise<string | undefined>;
  get appDir() { return this.folder?.dir; }

  async preflight() {
    (await this.openHelper()).close();
    if (!await canCaptureScreen(this.dir)) throw new AbortError(`${OS === 'macos' ? '「画面収録」の権限が必要です' : 'アプリの画面を撮影できません'}（「異変！」を押したときに、アプリの画面を残すため）`, permissionHints('screen'), 'preflight');
  }
  /** macOS は、要るフォルダを OS が作る */
  private async furnish() { if (OS !== 'macos') await furnishHome(this.folder.dir); }
  protected openHelper(): Promise<Helper> { return openHelper(this.dir); }
  async launch(options: AppStart) {
    this.options = options; this.program = await this.locate();
    this.folder = await testFolder(this.dir, `app-${this.name}`);
    await this.furnish(); this.helper = await this.openHelper();
    await this.begin('/', options.launch);
  }
  protected refuse(why: string) { return new AbortError(`アプリが、テスト専用の場所だけを使っていると確認できないため、何も消さずに中止しました。\n理由: ${why}`, ['普段のアプリを開いたままなら、閉じてから、もう一度実行してください', '保存先を自分で決めているアプリは、環境変数などでテスト専用の場所へ変えられるようにしてください', ...this.separate], 'safety'); }
  /** 最初の起動の前から、普段のデータが変わっていないか */
  async untouched() { const p = await this.usual?.touched().catch((e) => { throw this.refuse(messageOf(e)); }); if (p) { this.told = true; throw this.refuse(`普段のデータの場所が書き換わりました（${p}）`); } }
  /** 普段のデータの控えを取る前に、見張る場所を調べます */
  protected async survey(): Promise<void> {}
  protected async startApp(start: string) {
    if (start !== '/') throw new CheckError(`${this.title}では、start に「/」以外を書けません`);
    await this.survey(); await (this.usual ??= new UsualData(this.program.names)).remember().catch((e) => { throw this.refuse(messageOf(e)); }); this.log = '';
    const home = this.folder.dir;
    const env = Object.fromEntries(Object.entries({ ...this.envFor(this.target.env, process.env), ...await this.surroundings(home) }).filter(([, v]) => v !== undefined));
    this.child = this.run(this.program.exe, this.launchOptions?.args ?? this.target.args ?? [], env);
    for (const s of [this.child.stdout!, this.child.stderr!]) s.on('data', (d) => { this.log = (this.log + d).slice(-2000); });
    this.child.on('error', () => {}); process.once('exit', this.kill);
    for (let i = 0; i < 150; i++) {
      if (!this.running) throw new AbortError('アプリが起動せずに終わりました', [this.log.trim()]);
      // 開き直したときは動かさない。アプリが、前の位置に戻すかどうかを確かめられるようにするため
      // ウィンドウが出るまでは、位置を尋ねると断られる
      if (await this.appeared()) {
        if (!this.placed && !this.target.keepWindowPosition) await this.settleWindow();
        this.placed = true; return;
      }
      await delay(200);
    }
  }
  protected run(exe: string, args: string[], env: Record<string, string | undefined>): ChildProcess { return spawn(exe, args, { cwd: this.dir, env, stdio: ['ignore', 'pipe', 'pipe'] }); }
  /** ウィンドウが出たか。出ていれば、手前に出します */
  protected async appeared() { return this.ask<unknown>('bounds').then(() => this.ask('activate')).then(() => true, () => false); }
  /** 並べるときは縮める。アプリが中央に置いたり、前の位置に戻したりした結果を残し、操作パネルの下や画面の外にはみ出すときだけ寄せる。大きさは、並べるとき以外は変えない。製品の見た目が変わるため */
  protected async settleWindow() {
    const { shared } = this.options, area = nativeArea(this.options.area);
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
  protected get running() { return !!this.child?.pid && this.child.exitCode === null && this.child.signalCode === null; }
  async verifyIsolation() {
    if (!this.running) throw this.refuse('アプリが動いていません');
    await this.untouched();
    const open = await this.opened(this.program.names).catch((e) => { throw this.refuse(messageOf(e)); });
    if (open) throw this.refuse(`普段のデータを開いています（${open}）`);
  }
  protected override async leave() { if (this.running && await this.ask<boolean>('quit').catch(() => false)) for (let i = 0; i < 30 && this.running; i++) await delay(100); }
  /** 終わるときに書かれた分も、何かを消す前に確かめる */
  async halt() { await this.stop(); await this.untouched(); }
  protected async stop() {
    process.off('exit', this.kill); const c = this.child; if (!c?.pid) return;
    if (this.running) {
      await this.finish(c); for (let i = 0; i < 30 && this.running; i++) await delay(100);
      if (this.running) { c.kill('SIGKILL'); for (let i = 0; i < 30 && this.running; i++) await delay(100); }
    }
    if (this.swept === c) return;
    if (!await this.stopRest(c)) throw new AbortError('アプリから生まれたプログラムが終わらず、保存先を使い続けているかもしれないため、中止しました', ['残っているプログラムを終わらせてから、もう一度実行してください'], 'safety');
    this.swept = c;
  }
  /** 片付けを終えたプロセス。番号は使い回されるので、二度は止めない */
  private swept?: ChildProcess;
  /** アプリが終わった後に、アプリから生まれたプログラムが残っていれば止める。止めきれなければ false */
  protected async stopRest(_c: ChildProcess): Promise<boolean> { return true; }
  /** 終わるように頼みます。応えなければ、呼んだ側が強制終了します */
  protected async finish(c: ChildProcess) { c.kill('SIGTERM'); }
  async clearOwnData() { await this.folder.clear(); await this.furnish(); this.placed = false; }

  protected ask<T = any>(op: string, args: object = {}) { return this.helper!.call<T>(op, { pid: this.child!.pid, ...args }); }
  protected async tree(complete = false) {
    if (!this.running) throw new CheckError('アプリが終了しました');
    const roots = await this.ask<UiNode[]>('tree', { complete, ...(OS === 'macos' ? {} : { area: areaOf(this.options.area) }) });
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
  async tap(p: { x: number; y: number }, signal?: AbortSignal, _found?: Found) { this.notYet(signal); await this.ask('tap', p); }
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
  async open(): Promise<void> { throw new CheckError(`${this.title}では t.open を使えません。画面の操作で進んでください`); }
  async toScreen(rect: Rect): Promise<Rect | null> { return inPixels(rect); }
  async screenshot() { const [w] = await this.ask<{ id: number }[]>('windows'); if (!w) throw new Error('アプリのウィンドウがありません'); return captureWindowPng(w.id); }
  async alive() { return this.running && !!this.helper?.alive; }
  async close(): Promise<string | void> {
    try { await this.stop(); } finally { this.helper?.close(); }
    // もう中止はできないので、知らせるだけにする
    if (!this.told) return this.untouched().then(() => undefined, messageOf);
  }
}
