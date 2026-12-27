import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import path from 'node:path';
import type { AndroidAppTarget, Rect } from '../types.js';
import { AbortError, CheckError, delay } from '../core/errors.js';
import { AVD, avds, buildRunner, buildTools, checkBuildTools, connectEmulator, freePort, RUNNER, type Adb } from '../platform/android.js';
import { claim } from '../platform/claim.js';
import { DeviceWindow } from '../platform/device-window.js';
import { canCaptureScreen, run } from '../platform/mac.js';
import { Rpc } from '../platform/rpc.js';
import { NativeSurface } from './native-surface.js';
import type { AppStart, Found } from './surface.js';
import { nest, showsInTree, webDialog, type UiNode } from './tree.js';

/** アプリの途中に、OS が出す画面。許可・共有先・ファイルや写真の選択・サインイン。ほかのアプリ（設定・ブラウザなど）は、製品の画面とはみなさない */
const OS_PARTS = new Set(['android', 'com.google.android.gms', 'com.android.credentialmanager', ...['permissioncontroller', 'packageinstaller', 'intentresolver', 'documentsui', 'providers.media.module', 'photopicker'].flatMap((n) => [`com.android.${n}`, `com.google.android.${n}`])]);
/** 文字のある部品だけを囲んだ大きさ */
function contentSize(root: UiNode): [number, number] {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const go = (n: UiNode) => { const [x, y, w, h] = n.rect; if ((n.name || n.text) && w * h > 0) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x + w); box[3] = Math.max(box[3], y + h); } n.children.forEach(go); };
  go(root); return box[2] > box[0] ? [box[2] - box[0], box[3] - box[1]] : [0, 0];
}

/** `dumpsys window windows` から、画面に出ているウィンドウの持ち主を取り出す。OS がいつも出している帯と、別に見るキーボードは除く */
export function visibleWindows(dump: string): string[] {
  return dump.split(/\n(?=\s*Window #\d+ )/).filter((b) => /^\s*Window #\d+ /.test(b) && b.match(/\bisVisible=(\w+)/)?.[1] !== 'false' && !/\bty=(NAVIGATION_BAR|NAVIGATION_BAR_PANEL|STATUS_BAR|INPUT_METHOD)\b/.test(b)).map((b) => b.match(/\bpackage=(\S+)/)?.[1] ?? '');
}

/** 専用エミュレーターに入れたアプリ（Capacitor・React Native・ネイティブ） */
export class AndroidAppSurface extends NativeSurface {
  readonly view = 'android-app';
  private adb!: Adb; private stop?: () => void; private ports: string[][] = []; private runner?: ChildProcess; private socket?: Socket; private rpc!: Rpc; private id = ''; private activity = ''; private typed = ''; private screen = [0, 0];
  private window = new DeviceWindow((w) => /qemu|emulator/i.test(w.owner) && w.title.includes(AVD), 'エミュレーター'); private release?: () => Promise<void>;
  private kill = () => { this.socket?.destroy(); this.runner?.kill(); };
  constructor(private target: AndroidAppTarget, private dir: string) { super(); }

  async preflight() {
    if (!(await avds()).includes(AVD)) throw new AbortError(`専用のエミュレーター「${AVD}」がありません`, ['次のコマンドで作れます: npx anomalyhunt emulator create', '普段お使いのエミュレーターは使いません'], 'preflight');
    await checkBuildTools();
    if (!await canCaptureScreen()) throw new AbortError('「画面収録」の権限が必要です（押す場所の枠を、エミュレーターに重ねる位置を求めるため）', ['設定場所: システム設定 > プライバシーとセキュリティ > 画面収録とシステムオーディオ録音', 'このコマンドを実行しているターミナル（またはエディタ）を許可し、開き直してください'], 'preflight');
  }
  async launch(options: AppStart) {
    this.options = options; const apk = path.resolve(this.dir, this.target.path);
    const { stdout } = await run(path.join(await buildTools(), 'aapt2'), ['dump', 'badging', apk]).catch(() => { throw new AbortError(`APK を読めません: ${apk}`, ['targets の path と build を確かめてください']); });
    this.id = stdout.match(/^package: name='([^']+)'/m)?.[1] ?? ''; this.activity = this.target.activity ?? stdout.match(/^launchable-activity: name='([^']+)'/m)?.[1] ?? '';
    if (!this.id || !this.activity) throw new AbortError('APK から、起動する画面を読み取れませんでした', ['targets の activity に、起動する画面の名前を書いてください']);
    this.release = await claim('emulator', '専用エミュレーター');
    const runner = await buildRunner(this.dir); const { adb, stop } = await connectEmulator(); this.adb = adb; this.stop = stop;
    // キーボードが、初めて入力するときに手書きの案内を重ねて、押したつもりの場所を隠す。専用のエミュレーターなので止めておく
    await adb.shell('settings', 'put', 'secure', 'stylus_handwriting_enabled', '0').catch(() => {});
    await adb.install(runner, RUNNER); await this.startRunner();
    await this.calibrate();
    await adb.install(apk, this.id);
    // 端末の中の 127.0.0.1 を、この Mac の開発サーバーへつなぐ
    if (options.url) { const { port, protocol } = new URL(options.url); const p = port || (protocol === 'https:' ? '443' : '80'); await adb.run('reverse', `tcp:${p}`, `tcp:${p}`); this.ports.push(['reverse', '--remove', `tcp:${p}`]); }
    await this.begin('/');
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
  private async calibrate() { await this.window.calibrate(async () => { const [x, y, width, height, sw, sh] = await this.rpc.call<number[]>('marker'); this.screen = [sw, sh]; return { x, y, width, height, screen: [sw, sh] }; }); }
  override async recalibrate() { if (!this.window.ready) await this.calibrate(); }

  private extras() { return Object.entries({ ...this.options.env, ...this.target.env, ANOMALYHUNT: '1' }).flatMap(([k, v]) => ['--es', k, v]); }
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
  async halt() { await this.verifyIsolation(); await this.adb.shell('am', 'force-stop', this.id); }
  /** つなぎ先が別の端末に入れ替わっていないかを、消す直前にも確かめる */
  async clearOwnData() { await this.verifyIsolation(); const out = await this.adb.shell('pm', 'clear', this.id); if (!out.includes('Success')) throw new AbortError('アプリのデータを消せませんでした', [out.trim()], 'safety'); }
  protected async tree() {
    const roots = await this.inFront(async () => { const all = (await this.rpc.call<UiNode[]>('tree')).filter((r) => r.package !== RUNNER && !/launcher/i.test(r.package ?? '')); const top = all.find((r) => r.role !== 'keyboard'); return top && top.package !== this.id && !OS_PARTS.has(top.package ?? '') ? [] : all.filter((r) => r.role === 'keyboard' || r.package === this.id || OS_PARTS.has(r.package ?? '')); });
    // 画面いっぱいではないウィンドウは、手前に重なったダイアログ。OS の許可の画面は、ウィンドウは画面いっぱいで中身だけが小さく、後ろのアプリは一覧に出てこない
    const small = (h: number, w: number) => w * h < this.screen[0] * this.screen[1] * 0.85;
    for (const r of roots) if (!r.role && (small(r.rect[2], r.rect[3]) || r.package !== this.id && small(...contentSize(r)))) r.role = 'dialog';
    return roots.map(nest);
  }
  async tap(p: { x: number; y: number }, signal?: AbortSignal) { this.notYet(signal); await this.rpc.call('tap', p); await delay(80); }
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
    if (this.adb && await this.adb.isOurs()) { await this.halt().catch(() => {}); for (const p of this.ports) await this.adb.run(...p).catch(() => {}); if (this.stop) await this.adb.run('emu', 'kill').catch(() => {}); }
    this.socket?.end(); this.runner?.kill(); this.stop?.();
    await this.release?.();
  }
}
