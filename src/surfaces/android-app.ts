import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import path from 'node:path';
import type { AndroidAppTarget, Rect } from '../types.js';
import { AbortError, CheckError, MissingDeviceError, delay } from '../core/errors.js';
import { AVD, avdmanager, avds, buildRunner, buildTools, checkBuildTools, connectEmulator, createEmulator, freePort, RUNNER, toolName, type Adb } from '../platform/android.js';
import { claim } from '../platform/claim.js';
import { DeviceWindow } from '../platform/device-window.js';
import { canCaptureScreen, permissionHints } from '../platform/desktop.js';
import { OS, run } from '../platform/os.js';
import { Rpc } from '../platform/rpc.js';
import { NativeSurface } from './native-surface.js';
import type { AppStart, Found, Outside, Point, Surface } from './surface.js';
import { nest, showsInTree, webDialog, type UiNode } from './tree.js';

/** アプリの途中に、OS が出す画面。許可・共有先・ファイルや写真の選択・サインイン。ほかのアプリ（設定・ブラウザなど）は、製品の画面とはみなさない */
const KEYBOARD = `${RUNNER}/.Keyboard`;
const OS_PARTS = new Set(['android', 'com.google.android.gms', 'com.android.credentialmanager', ...['permissioncontroller', 'packageinstaller', 'intentresolver', 'documentsui', 'providers.media.module', 'photopicker'].flatMap((n) => [`com.android.${n}`, `com.google.android.${n}`])]);
/** 文字のある部品だけを囲んだ大きさ */
function contentSize(root: UiNode): [number, number] {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const go = (n: UiNode) => { const [x, y, w, h] = n.rect; if ((n.name || n.text) && w * h > 0) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x + w); box[3] = Math.max(box[3], y + h); } n.children.forEach(go); };
  go(root); return box[2] > box[0] ? [box[2] - box[0], box[3] - box[1]] : [0, 0];
}

const isToolbar = (n: UiNode): boolean => /^floating_toolbar/.test(n.id ?? '') || n.children.some(isToolbar);
/** `dumpsys window windows` から、画面に出ているウィンドウの持ち主を取り出す。OS がいつも出している帯と、別に見るキーボードは除く */
export function visibleWindows(dump: string): string[] {
  return dump.split(/\n(?=\s*Window #\d+ )/).filter((b) => /^\s*Window #\d+ /.test(b) && b.match(/\bisVisible=(\w+)/)?.[1] !== 'false' && !/\bty=(NAVIGATION_BAR|NAVIGATION_BAR_PANEL|STATUS_BAR|INPUT_METHOD)\b/.test(b)).map((b) => b.match(/\bpackage=(\S+)/)?.[1] ?? '');
}

/** 専用エミュレーターに入れたアプリ（Capacitor・React Native・ネイティブ） */
export class AndroidAppSurface extends NativeSurface {
  readonly view = 'android-app';
  private adb!: Adb; private stop?: () => void; private ports: string[][] = []; private runner?: ChildProcess; private socket?: Socket; private rpc!: Rpc; private apk = ''; private id = ''; private activity = ''; private typed = ''; private screen = [0, 0];
  private window: DeviceWindow; private release?: () => Promise<void>;
  private kill = () => { this.socket?.destroy(); this.runner?.kill(); };
  constructor(private target: AndroidAppTarget, private dir: string) { super(); this.window = new DeviceWindow((w) => /qemu|emulator/i.test(w.owner) && w.title.includes(AVD), 'エミュレーター', dir); }

  async preflight(headless = false) {
    // 作るかを聞くのは、ほかの条件がそろってから。作った直後に、別の理由で中止しないように
    await checkBuildTools();
    if (!headless && !await canCaptureScreen(this.dir)) throw new AbortError(`${OS === 'macos' ? '「画面収録」の権限が必要です' : 'エミュレーターのウィンドウを撮影できません'}（押す場所の枠を、エミュレーターに重ねる位置を求めるため）`, permissionHints('screen'), 'preflight');
    if (!(await avds()).includes(AVD)) throw new MissingDeviceError(`専用のエミュレーター「${AVD}」がありません`, ['次のコマンドで作れます: npx anomalyhunt emulator create', '普段お使いのエミュレーターは使いません'], `専用のエミュレーター「${AVD}」`, 'npx anomalyhunt emulator create', {
      title: `専用のエミュレーター「${AVD}」を作りますか？`,
      message: `テストだけに使うエミュレーターがないため、まだ始めていません。作ると、エミュレーターの一覧に「${AVD}」が加わり、ディスクを使います。普段お使いのエミュレーターには触れません。\n消すときは: ${await avdmanager()} delete avd -n ${AVD}`,
      yes: '作って始める', no: '作らずに中止',
    }, () => createEmulator());
  }
  async launch(options: AppStart) {
    this.options = options; const apk = this.apk = path.resolve(this.dir, this.target.path);
    const { stdout } = await run(path.join(await buildTools(), toolName('aapt2')), ['dump', 'badging', apk]).catch(() => { throw new AbortError(`APK を読めません: ${apk}`, ['targets の path と build を確かめてください']); });
    this.id = stdout.match(/^package: name='([^']+)'/m)?.[1] ?? ''; this.activity = this.target.activity ?? stdout.match(/^launchable-activity: name='([^']+)'/m)?.[1] ?? '';
    if (!this.id || !this.activity) throw new AbortError('APK から、起動する画面を読み取れませんでした', ['targets の activity に、起動する画面の名前を書いてください']);
    this.release = await claim('emulator', '専用エミュレーター');
    const runner = await buildRunner(this.dir); const { adb, stop } = await connectEmulator(options.headless); this.adb = adb; this.stop = stop;
    // キーボードが、初めて入力するときに手書きの案内を重ねて、押したつもりの場所を隠す。専用のエミュレーターなので止めておく
    await adb.shell('settings', 'put', 'secure', 'stylus_handwriting_enabled', '0').catch(() => {});
    // 強制終了などで、操作役のキーボードのまま残っていたら、OS の既定に戻す
    if (await this.ime() === KEYBOARD) await adb.shell('ime', 'reset');
    await adb.install(runner, RUNNER); await this.startRunner();
    await this.calibrate();
    await adb.install(apk, this.id);
    // 端末の中の 127.0.0.1 を、パソコンの開発サーバーへつなぐ
    if (options.url) { const { port, protocol } = new URL(options.url); const p = port || (protocol === 'https:' ? '443' : '80'); await adb.run('reverse', `tcp:${p}`, `tcp:${p}`); this.ports.push(['reverse', '--remove', `tcp:${p}`]); }
    await this.begin('/', options.launch);
  }
  private async startRunner() {
    const token = randomUUID().replaceAll('-', ''), port = await freePort(); let log = '';
    this.runner = this.adb.spawn('shell', 'am', 'instrument', '-w', '-e', 'token', token, `${RUNNER}/.Server`); process.once('exit', this.kill);
    for (const s of [this.runner.stdout!, this.runner.stderr!]) s.on('data', (d) => { log = (log + d).slice(-1500); });
    await this.adb.run('forward', `tcp:${port}`, `localabstract:anomalyhunt-${token.slice(0, 8)}`); this.ports.push(['forward', '--remove', `tcp:${port}`]);
    for (const until = Date.now() + 60_000; ;) {
      if (this.runner.exitCode !== null || Date.now() > until) throw new AbortError('エミュレーターの中で、画面の操作役を起動できませんでした', [log.trim()], 'preflight');
      const s = connect(port, '127.0.0.1'); s.on('error', () => {}); const rpc = new Rpc(s, s, token);
      if (await rpc.call('ping', {}, 3000).then(() => true, () => false)) { this.socket = s; this.rpc = rpc; return; }
      s.destroy(); await delay(300);
    }
  }
  private async calibrate() {
    if (this.options.headless) { this.screen = (await this.rpc.call<number[]>('marker')).slice(4); return; } // 枠を出さないので、ウィンドウの位置は要らない
    await this.window.calibrate(async () => { const [x, y, width, height, sw, sh] = await this.rpc.call<number[]>('marker'); this.screen = [sw, sh]; return { x, y, width, height, screen: [sw, sh] }; }, this.options.area);
  }
  override async recalibrate() { if (this.options.headless) return; if (this.window.ready) await this.window.keepIn(this.options.area); if (!this.window.ready) await this.calibrate(); }

  private extras() { return Object.entries(this.envFor(this.target.env)).flatMap(([k, v]) => ['--es', k, v]); }
  protected async startApp(start: string) {
    this.typed = '';
    const out = await this.adb.shell('am', 'start', '-W', '-n', `${this.id}/${this.activity}`, ...this.extras()); if (/^Error/m.test(out)) throw new AbortError('アプリを起動できませんでした', [out.trim()]);
    if (start !== '/') await this.open(start);
  }
  async open(url: string) {
    if (!/^[a-z][\w+.-]*:/i.test(url)) throw new CheckError('アプリの中の場所は、アプリが受け付ける URL（例: myapp://notes/1）で書いてください');
    const out = await this.adb.shell('am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', url, '-p', this.id); if (/^Error/m.test(out)) throw new CheckError(`アプリが「${url}」を受け付けませんでした`);
  }
  async verifyIsolation() { if (!await this.adb.isOurs()) throw new AbortError('専用のエミュレーターだと確認できないため、何も消さずに中止しました', [], 'safety'); }
  protected override async leave() { await this.rpc.call('key', { key: 'HOME' }); await delay(1500); }
  /** キーボードを戻せていなければ、ここで戻す。戻せないまま、次の項目を始めない */
  async halt() { await this.verifyIsolation(); await this.adb.shell('am', 'force-stop', this.id); await this.insertEnd(); }
  /** つなぎ先が別の端末に入れ替わっていないかを、消す直前にも確かめる */
  async clearOwnData() { await this.verifyIsolation(); const out = await this.adb.shell('pm', 'clear', this.id); if (!out.includes('Success')) throw new AbortError('アプリのデータを消せませんでした', [out.trim()], 'safety'); await this.dropAdded(); await this.dropWidgets(); }
  /** ホーム画面に置いたウィジェットは、データを消しても残る。残っているときだけ、アプリを入れ直して消す */
  private async dropWidgets() {
    const all = await this.adb.shell('dumpsys', 'appwidget'); if (!all.split('\n').some((l) => l.trim().startsWith('provider=') && l.includes(`ComponentInfo{${this.id}/`))) return;
    await this.adb.run('uninstall', this.id); await this.adb.install(this.apk, this.id);
  }
  protected async tree() {
    const roots = await this.inFront(async () => { const all = (await this.rpc.call<UiNode[]>('tree')).filter((r) => r.package !== RUNNER && (r.package === this.id || !/launcher/i.test(r.package ?? ''))); const top = all.find((r) => r.role !== 'keyboard'); return top && top.package !== this.id && !OS_PARTS.has(top.package ?? '') ? [] : all.filter((r) => r.role === 'keyboard' || r.package === this.id || OS_PARTS.has(r.package ?? '')); });
    // 画面いっぱいではないウィンドウは、手前に重なったダイアログ。OS の許可の画面は、ウィンドウは画面いっぱいで中身だけが小さく、後ろのアプリは一覧に出てこない
    const small = (h: number, w: number) => w * h < this.screen[0] * this.screen[1] * 0.85;
    // 文字を選んだときの、つまみは中身がなく、「コピー」などの帯は後ろを押せる。どちらもダイアログではない
    const shown = roots.filter((r) => r.role || contentSize(r)[0] || r.rect[2] * r.rect[3] > this.screen[0] * this.screen[1] * 0.02);
    const front = shown.filter((r) => !r.role && (small(r.rect[2], r.rect[3]) || r.package !== this.id && small(...contentSize(r)))); // 手前から順
    if (front.some((r) => !isToolbar(r))) front[0].role = 'dialog';
    return shown.map(nest);
  }
  async tap(p: { x: number; y: number }, signal?: AbortSignal) { this.notYet(signal); await this.rpc.call('tap', p); await delay(80); }
  /** 途中の位置に打つ間だけ、キーボードを操作役のものに替える。ふだんの入力（type）は中身ごと置き換えるので、途中には打てず、飾り付きの文も壊れる */
  private keyboard = { usual: '' }; // t.device.app の相手とも共有する
  async insert(text: string) {
    if (!this.keyboard.usual) {
      this.keyboard.usual = await this.ime();
      await this.adb.shell('ime', 'enable', KEYBOARD); await this.adb.shell('ime', 'set', KEYBOARD);
    }
    if (!await this.rpc.call<boolean>('insert', { text })) throw new CheckError('文字を入力できませんでした。先に、入力欄を押してください');
  }
  async insertEnd() { const id = this.keyboard.usual; if (id) { await this.adb.shell('ime', 'set', id); if (await this.ime() !== id) throw new AbortError('エミュレーターのキーボードを、元に戻せませんでした', [`元のキーボード: ${id}`]); await this.adb.shell('ime', 'disable', KEYBOARD); this.keyboard.usual = ''; } }
  private async ime() { return (await this.adb.shell('settings', 'get', 'secure', 'default_input_method')).trim(); }
  async doubleTap(p: Point) { await this.rpc.call('doubleTap', p); }
  async trace(points: Point[], fast = false) { await this.rpc.call('path', { points: points.map((p) => [p.x, p.y]), seconds: fast ? 0.12 : 0.25, fast }); }
  /** t.device.addFile で入れたもの。次の項目の始めと、終わるときに消す */
  private added: string[] = [];
  private async dropAdded() { if (!this.added.length) return; for (const f of this.added.splice(0)) await this.adb.shell('rm', '-f', f); await this.scan(); }
  readonly outside: Outside = {
    home: async () => { await this.rpc.call('key', { key: 'HOME' }); await delay(1500); },
    open: async (id = this.id) => {
      const activity = id === this.id ? `${this.id}/${this.activity}` : (await this.adb.shell('cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', id)).trim().split('\n').at(-1) ?? '';
      // 一覧から開くときと同じ形で開くと、動いているアプリは、開き直さずに手前へ出る
      const out = activity.includes('/') ? await this.adb.shell('am', 'start', '-W', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-n', activity) : 'Error'; if (/^Error/m.test(out)) throw new CheckError(`アプリ「${id}」を手前に出せません。専用のエミュレーターに入っているかを確かめてください`); await delay(500);
    },
    // 通信と位置合わせは共有し、読む相手だけを変える
    app: (id): Surface => {
      const s: AndroidAppSurface = Object.create(this); s.id = id; if (id !== 'home') return s;
      const find = s.find.bind(s); let known = false;
      s.find = async (t) => { if (!known) { s.id = await this.launcher(); known = true; } return find(t); }; return s;
    },
    addFile: async (file) => {
      await this.verifyIsolation(); const to = `/sdcard/${/\.(png|jpe?g|webp|gif|heic)$/i.test(file) ? 'Pictures' : /\.(mp4|mov|m4v|webm)$/i.test(file) ? 'Movies' : 'Download'}/${path.basename(file)}`;
      if (!this.added.includes(to)) {
        const now = await this.adb.shell('sha256sum', to).then((x) => x.trim().split(/\s/)[0], (e) => { if (/No such file/.test(`${e.stderr}${e.stdout}`)) return null; throw e; });
        if (now === createHash('sha256').update(await readFile(file)).digest('hex')) return; // 元からあるものは、そのまま使い、消しもしない
        if (now !== null) throw new CheckError(`端末に、同じ名前の別のファイル「${path.basename(file)}」がすでにあります。ファイルの名前を変えてください`);
        this.added.push(to);
      }
      await this.adb.run('push', file, to); await this.scan();
    },
    readFile: async (name, group) => {
      if (group) throw new CheckError('group は、iOS のアプリだけで使えます'); await this.verifyIsolation();
      if (path.isAbsolute(name) || name.split('/').includes('..')) throw new CheckError('アプリの保存場所の中の、相対パスで書いてください（例: files/notes.json）');
      // 失敗の理由は、中身とは別に、先に確かめる
      const said = (e: any) => `${e.stderr}${e.stdout}`, none = () => new CheckError(`アプリの保存場所に「${name}」がありません`), quoted = (p: string) => `'${p.replaceAll("'", "'\\''")}'`;
      const release = await this.adb.shell('run-as', this.id, 'ls', name).then(() => false, (e) => { if (/not debuggable/.test(said(e))) return true; throw none(); });
      if (!release) return this.adb.raw(`run-as ${this.id} cat ${quoted(name)}`);
      // 配布用のアプリは、OS がほかから読ませない。Google Play のないエミュレーターでだけ、管理者の権限で読める
      if (await this.adb.shell('su', '0', 'id', '-u').then((x) => x.trim() !== '0', () => true)) throw new CheckError('配布用にビルドしたアプリの保存場所は、Google Play のないシステムイメージで作った専用エミュレーターでだけ読めます。作り直し方: npx anomalyhunt guide targets');
      const file = `/data/user/0/${this.id}/${name}`; await this.adb.shell('su', '0', 'ls', file).catch(() => { throw none(); });
      return this.adb.raw(`su 0 cat ${quoted(file)}`);
    },
  };
  private async launcher() { const out = await this.adb.shell('cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'); return out.trim().split('\n').at(-1)!.split('/')[0]; }
  /** 写真やファイルの一覧に、入れたものを反映する */
  private async scan() { await this.adb.shell('content', 'call', '--uri', 'content://media', '--method', 'scan_volume', '--arg', 'external_primary').catch(() => {}); }
  async longPress(p: { x: number; y: number }, seconds: number) { await this.rpc.call('press', { ...p, seconds }); }
  async drag(from: { x: number; y: number }, to: { x: number; y: number }) { await this.rpc.call('drag', { ...from, toX: to.x, toY: to.y, hold: 0.6, seconds: 0.8 }); }
  protected async scroll(from: { x: number; y: number }, to: { x: number; y: number }) { await this.rpc.call('drag', { ...from, toX: to.x, toY: to.y }); }
  async type(text: string) { this.typed += text; if (!await this.rpc.call<boolean>('text', { text: this.typed })) throw new CheckError('文字を入力できませんでした') /* 1文字ずつ来るので、伏せる値の一部でも、ここでは分からない */; }
  async clearFocused(_found?: Found) { this.typed = ''; if (!await this.rpc.call<boolean>('text', { text: '' })) throw new CheckError('押しても入力欄にカーソルが入りませんでした'); }
  async key(key: string, modifiers: string[]) { const name = ({ Enter: 'ENTER', Tab: 'TAB', Escape: 'ESCAPE', Backspace: 'DEL', Space: 'SPACE' } as Record<string, string>)[key]; if (!name || modifiers.length) throw new CheckError('Android のアプリで送れるキーは、Enter・Tab・Escape・Backspace・Space だけです'); await this.rpc.call('key', { key: name }); }
  /** キーボードが出ているときは、1回目はキーボードを閉じるだけになる */
  override async back() { if (await this.rpc.call<boolean>('keyboard')) { await this.rpc.call('key', { key: 'BACK' }); await delay(400); } await this.rpc.call('key', { key: 'BACK' }); }
  async toScreen(r: Rect) { return this.window.toScreen(r); }
  /** 画像には画面全体が写る。一方、操作役は、ダイアログの後ろに見えているウィンドウや、ウェブの画面のダイアログの後ろを読めない。
   * 画面に出ているウィンドウを OS に尋ね、このアプリ以外のものか、読めていないものがあれば、見えているとみなす */
  override async shows(texts: string[]) {
    try {
      const all = await this.rpc.call<UiNode[] | null>('screen'); if (!all || webDialog(all) || showsInTree(all, texts)) return true;
      const out = visibleWindows(await this.adb.shell('dumpsys', 'window', 'windows')); const mine = all.filter((r) => r.package === this.id);
      return !out.length || out.some((p) => p !== this.id) || out.length > mine.length;
    } catch { return true; }
  }
  async screenshot() { return this.adb.raw('screencap', '-p'); }
  async alive() { return this.rpc.alive && this.rpc.call('ping', {}, 5000).then(() => true, () => false); }
  async close() {
    this.window.stop(); process.off('exit', this.kill);
    if (this.adb && await this.adb.isOurs()) { await this.halt().catch(() => {}); await this.dropAdded().catch(() => {}); for (const p of this.ports) await this.adb.run(...p).catch(() => {}); if (this.stop) await this.adb.run('emu', 'kill').catch(() => {}); }
    this.socket?.end(); this.runner?.kill(); this.stop?.();
    await this.release?.();
  }
}
