import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Rect } from '../types.js';
import { AbortError, BusyError, CheckError, MissingDeviceError, StopError, delay, isAlive, messageOf } from '../core/errors.js';
import { claim } from '../platform/claim.js';
import { DeviceWindow } from '../platform/device-window.js';
import type { DesktopWindow } from '../platform/desktop.js';
import { canCaptureScreen, permissionHints } from '../platform/mac.js';
import { run, userTemp } from '../platform/os.js';
import { sourceOf } from './chromium.js';
import { lifted, offsetIn, pick, split } from './frames.js';
import { inPage } from './in-page.js';
import type { AppStart, Found, Point, SurfaceTarget } from './surface.js';
import { WebSurface } from './web-surface.js';

/** この名前のデバイスだけを使います。ほかのデバイスには触れません。 */
export const DEVICE_NAME = 'Anomaly Hunt';
/** 目印は大きいほど、縮尺を正確に求められる。fixed にすると、Safari がツールバーまで同じ色に染める */
const MARKER_INSET = 30;
const MARKER_PAGE = `data:text/html,${encodeURIComponent(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>位置合わせ</title><style>body{margin:0;background:#fff}div{position:absolute;inset:${MARKER_INSET}px;background:#f0f}</style><div></div>`)}`;
/** 撮影してよいのは、シミュレーターを映すアプリのウィンドウだけ。題名だけで探すと、無関係なウィンドウまで撮ってしまう */
const SIMULATOR_APPS = ['Device Hub', 'DeviceHub', 'Simulator'];
const exists = (p: string) => access(p).then(() => true, () => false);
export const simctl = async (...args: string[]) => (await run('xcrun', ['simctl', ...args], { timeout: 180_000, maxBuffer: 32 << 20 })).stdout;

export interface Device { udid: string; name: string; state: string; isAvailable: boolean; runtime: string }
export async function dedicatedDevice(): Promise<Device | undefined> {
  const { devices } = JSON.parse(await simctl('list', 'devices', '-j')) as { devices: Record<string, Omit<Device, 'runtime'>[]> };
  return Object.entries(devices).flatMap(([runtime, ds]) => ds.map((d) => ({ ...d, runtime }))).find((d) => d.name === DEVICE_NAME && d.isAvailable);
}

/** 専用デバイスを作ります。コマンドで明示したときと、ないと分かって人が認めたときだけ呼ばれます。 */
export async function createDedicatedDevice(): Promise<string> {
  if (await dedicatedDevice()) return `「${DEVICE_NAME}」はすでにあります`;
  const safari = parseFloat((await run('safaridriver', ['--version'])).stdout.match(/Safari (\d+\.\d+)/)?.[1] ?? '0');
  const { runtimes } = JSON.parse(await simctl('list', 'runtimes', '-j')) as { runtimes: { identifier: string; version: string; isAvailable: boolean; platform?: string; supportedDeviceTypes: { identifier: string; name: string; productFamily: string }[] }[] };
  // Mac の safaridriver は、自分より新しい世代の iOS を操作できない
  const usable = runtimes.filter((r) => r.isAvailable && r.identifier.includes('.iOS-') && parseInt(r.version) <= Math.floor(safari))
    .sort((a, b) => parseFloat(b.version) - parseFloat(a.version));
  if (!usable.length) throw new AbortError(`この Mac の Safari（${safari}）で操作できる iOS のランタイムがありません`, [`Xcode の設定 > Components で、iOS ${Math.floor(safari)} 以下のランタイムを追加してください`], 'preflight');
  const phones = usable[0].supportedDeviceTypes.filter((d) => d.productFamily === 'iPhone');
  const type = phones.find((d) => /^iPhone \d+$/.test(d.name)) ?? phones[0];
  await simctl('create', DEVICE_NAME, type.identifier, usable[0].identifier);
  return `「${DEVICE_NAME}」を作りました（${type.name} / iOS ${usable[0].version}）。消すときは: xcrun simctl delete "${DEVICE_NAME}"`;
}

export const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

/** 前回の異常終了で残った safaridriver があると、新しいセッションを作れない。控えと一致する、自分が起動したものだけを止める */
const driverNote = async () => path.join(await userTemp(), 'anomalyhunt-safaridriver.json');
/** 専用シミュレーターの中の Safari だけを終わらせます。もう止まっているときのほかは、終わらせられなければ中止します */
async function stopSafari(udid: string) {
  try { await run('xcrun', ['simctl', 'terminate', udid, 'com.apple.mobilesafari'], { timeout: 20_000 }); }
  catch (e) { if (!/found nothing to terminate|current state: Shutdown/i.test(messageOf(e))) throw new AbortError('専用シミュレーターの Safari を終わらせられないため、中止しました（前の項目のダイアログが残り、次の項目を巻き込むのを防ぐため）', [`次のコマンドで、専用シミュレーターを終了してから、もう一度実行してください: xcrun simctl shutdown "${DEVICE_NAME}"`, messageOf(e).trim().split('\n').at(-1)!.trim()]); }
}
/** 終わったと確かめるまで待ちます。終わらなければ、残った要求が次のセッションに届くかもしれないので、中止します */
export async function stopProcess(kill: (signal?: NodeJS.Signals) => void, alive: () => boolean, pid?: number, ms = 5000) {
  if (!alive()) return; kill(); let forced = false; const from = Date.now();
  while (alive()) {
    const spent = Date.now() - from; if (spent > ms) throw new AbortError('safaridriver を終わらせられないため、中止しました', [`次のコマンドで終わらせてから、もう一度実行してください: kill -9 ${pid ?? '（safaridriver の PID）'}`]);
    if (!forced && spent > ms * 0.4) { forced = true; kill('SIGKILL'); } await delay(50);
  }
}
/** 前の実行が、片付けずに終わっていれば true。控えは、Safari を終わらせるまで消さない */
async function stopLeftoverDriver(): Promise<boolean> {
  let left = false;
  try {
    const { pid, port, owner } = JSON.parse(await readFile(await driverNote(), 'utf8')) as { pid: number; port: number; owner: number }; left = true;
    const { stdout } = await run('ps', ['-o', 'command=', '-p', String(pid)]);
    if (stdout.trim().endsWith(`safaridriver -p ${port}`)) {
      if (owner !== process.pid && isAlive(owner)) throw new AbortError('専用シミュレーターを、ほかの異変探しテストが使っています', [`先に、動いているほうを閉じてください（PID ${owner}）`], 'preflight');
      await stopProcess((signal) => { try { process.kill(pid, signal); } catch { /* もう終わっている */ } }, () => isAlive(pid), pid); }
  } catch (e) { if (e instanceof AbortError) throw e; /* 控えがないか、すでに終わっている */ }
  return left;
}

/** 専用シミュレーターを使う準備と権限を確かめます */
export async function simulatorPreflight(headless = false): Promise<Device> {
  try { await simctl('help'); } catch { throw new AbortError('iOS シミュレーターを使えません', ['Xcode をインストールし、一度起動してください', '設定場所: Xcode > Settings > Locations > Command Line Tools'], 'preflight'); }
  // 作るかを聞くのは、ほかの条件がそろってから。作った直後に、別の理由で中止しないように
  if (!headless && !await canCaptureScreen()) throw new AbortError('「画面収録」の権限が必要です（押す場所の枠を、シミュレーターに重ねる位置を求めるため）', permissionHints('screen'), 'preflight');
  const device = await dedicatedDevice();
  if (!device) throw new MissingDeviceError(`専用のシミュレーター「${DEVICE_NAME}」がありません`, ['次のコマンドで作れます: npx anomalyhunt simulator create', '普段お使いのシミュレーターは使いません'], `専用のシミュレーター「${DEVICE_NAME}」`, 'npx anomalyhunt simulator create', {
    title: `専用のシミュレーター「${DEVICE_NAME}」を作りますか？`,
    message: `テストだけに使うシミュレーターがないため、まだ始めていません。作ると、デバイスの一覧に「${DEVICE_NAME}」が加わり、ディスクを使います。普段お使いのシミュレーターには触れません。\n消すときは: xcrun simctl delete "${DEVICE_NAME}"`,
    yes: '作って始める', no: '作らずに中止',
  }, createDedicatedDevice);
  return device;
}
export async function showSimulator(udid: string) {
  const dev = (await run('xcode-select', ['-p'])).stdout.trim();
  const hub = path.join(dev, '..', 'Applications', 'DeviceHub.app');
  // Xcode 27 以降は DeviceHub、それより前は Simulator.app
  if (await exists(hub)) await run('open', [`devices://device/open?id=${udid}`]);
  else await run('open', ['-a', path.join(dev, 'Applications', 'Simulator.app'), '--args', '-CurrentDeviceUDID', udid]);
}
export const simulatorWindow = (dir: string) => new DeviceWindow((w: DesktopWindow) => SIMULATOR_APPS.includes(w.owner) && w.title.includes(DEVICE_NAME), 'シミュレーター', dir,
  ['ウィンドウに「Connecting display...」と出たまま変わらないときは、Device Hub を強制終了してから、もう一度実行してください']);

/** ダイアログが開いていて、命令を受け付けなかった */
class OpenDialog extends Error {}
const DIALOG_MS = 800;
type Element = Record<string, string>;
/** ページの中で動かす関数。名前か URL の一部が合う iframe を探します */
function framesNamed(name: string) {
  const out: [unknown, boolean][] = []; const go = (n: any) => { for (const e of n.children ?? []) {
    if (e.tagName === 'IFRAME' || e.tagName === 'FRAME') { let url = e.src ?? ''; try { url = e.contentWindow.location.href; } catch { /* 別のサイト */ } const same = ['title', 'aria-label', 'name'].some((k) => e.getAttribute(k) === name); if (same || url.includes(name)) out.push([e, same]); }
    if (e.shadowRoot) go(e.shadowRoot); go(e); } };
  go(document); return out;
}
/** ページの中で動かす関数。指を動かしても、Safari がページを送り始めない場所か。送り始めると、safaridriver が答えを返さなくなる */
function staysPut(x: number, y: number, across: boolean, along: boolean) {
  let e: any = document.elementFromPoint(x, y); while (e?.shadowRoot) { const i = e.shadowRoot.elementFromPoint(x, y); if (!i || i === e) break; e = i; }
  if (!e || e.tagName === 'IFRAME') return false; let pans = [true, true];
  for (; e; e = e.parentElement ?? e.getRootNode().host) { const t = getComputedStyle(e).touchAction; if (t && t !== 'auto' && t !== 'manipulation') pans = [pans[0] && /pan-(x|left|right)/.test(t), pans[1] && /pan-(y|up|down)/.test(t)]; }
  return !(across && pans[0]) && !(along && pans[1]);
}
/** ページの中で動かす関数。本物の指と同じ順番で、イベントを発生させます。指の相手は、最初に触れたものから変わりません */
function fingerInPage(points: { x: number; y: number }[], ms: number, hold: number, done: (ok: boolean) => void) {
  let win: any = window, at = points[0], ox = 0, oy = 0, el: any = document.elementFromPoint(at.x, at.y);
  for (;;) {
    if (el?.shadowRoot) { const i = el.shadowRoot.elementFromPoint(at.x - ox, at.y - oy); if (i && i !== el) { el = i; continue; } }
    if (el?.tagName !== 'IFRAME') break; const d = el.contentDocument; if (!d) return done(false); // 別のサイトの iframe
    const b = el.getBoundingClientRect(); ox += b.x + el.clientLeft; oy += b.y + el.clientTop; win = el.contentWindow; el = d.elementFromPoint(at.x - ox, at.y - oy);
  }
  if (!el) return done(false);
  const fire = (kind: string, p: { x: number; y: number }) => {
    const x = p.x - ox, y = p.y - oy, base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: win }, up = kind === 'up';
    el.dispatchEvent(new win.PointerEvent(`pointer${kind}`, { ...base, pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: up ? 0 : 1 }));
    const t = [new win.Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x + win.scrollX, pageY: y + win.scrollY })];
    el.dispatchEvent(new win.TouchEvent({ down: 'touchstart', move: 'touchmove', up: 'touchend' }[kind], { bubbles: true, cancelable: true, composed: true, touches: up ? [] : t, targetTouches: up ? [] : t, changedTouches: t }));
  };
  fire('down', at); const path = points.slice(1); const step = () => { const p = path.shift(); if (!p) { fire('up', at); return done(true); } fire('move', at = p); setTimeout(step, ms); }; setTimeout(step, hold);
}
const DOWN = { type: 'pointerDown', button: 0 }; const to = (p: Point, duration = 0) => ({ type: 'pointerMove', duration, x: p.x, y: p.y, origin: 'viewport' });
const FAR = new CheckError('ページを大きくスクロールした後では、この操作を使えません（safaridriver の制限）。ページの上のほうで行うか、項目の skipOn に、実行先の名前を書いてください');
/** 点と点の間を、細かく分けます */
const dense = (points: Point[], n: number) => points.slice(1).flatMap((p, i) => Array.from({ length: n }, (_, k) => ({ x: points[i].x + (p.x - points[i].x) * (k + 1) / n, y: points[i].y + (p.y - points[i].y) * (k + 1) / n })));

/** 専用シミュレーターの Safari。macOS 付属の safaridriver で操作します。 */
export class IosSimulatorSurface extends WebSurface {
  readonly view = 'ios';
  private driver?: ChildProcess;
  private base = '';
  private session = '';
  private device!: Device;
  private booted = false;
  private killDriver = () => { this.driver?.kill(); };
  /** 控えを書いたか。ほかの実行の控えは消さない */
  private noted = false;
  /** Safari の中に、前のセッションのものが残っているかもしれない */
  private stale = false;
  protected async quitSafari() { this.stale = true; await stopSafari(this.device.udid); this.stale = false; }
  private window: DeviceWindow; private release?: () => Promise<void>;
  /** 枠を重ねる作業領域。シミュレーターのウィンドウが、ここからはみ出していれば動かす */
  private area!: Rect;
  /** dir は、ウィンドウを動かす操作役を置くプロジェクトのフォルダ。省くと、いまのフォルダ */
  constructor(dir = process.cwd()) { super(); this.window = simulatorWindow(dir); }
  async setArea(area: Rect) { this.area = area; }

  private headless = false;
  async preflight(headless = false) { this.device = await simulatorPreflight(headless); }

  private async api(method: string, route: string, body?: unknown, ms = 60_000): Promise<any> {
    const res = await fetch(this.base + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    const { value } = await res.json() as { value: any };
    if (!res.ok) {
      if (value?.error === 'unexpected alert open') throw new OpenDialog();
      // 切り替えの途中は、文書がまだないという JavaScript のエラーになる
      if (route.endsWith('/execute/sync') && /navigat|document|frame/i.test(value?.message ?? '') && value?.error !== 'no such window') throw new BusyError();
      throw new Error(`${value?.error ?? res.status}: ${value?.message ?? ''}`);
    }
    return value;
  }
  /** ダイアログが開いていたら、答えてからやり直す。断られた命令は、まだ何もしていない */
  private async s(method: string, route: string, body?: unknown): Promise<any> {
    for (let i = 0; ; i++) { try { return await this.once(method, route, body); } catch (e) { if (!(e instanceof OpenDialog) || i > 8) throw e; await this.pollDialog(); } }
  }
  private once(method: string, route: string, body?: unknown) { return this.api(method, `/session/${this.session}${route}`, body); }
  private js(fn: Function, ...args: unknown[]) { return this.s('POST', '/execute/sync', { script: `return (${fn}).apply(null, arguments)`, args: args.slice(0, args.findLastIndex((a) => a !== undefined) + 1) }); }

  // ---- ページのダイアログ
  private answers: (boolean | string)[] = [];
  dialogTexts: string[] = [];
  answerDialog(answer: boolean | string) { this.answers.push(answer); }
  async pollDialog() {
    for (;;) {
      const text: string | null = await this.once('GET', '/alert/text').catch(() => null); if (text === null) return;
      const answer = this.answers.shift();
      if (answer === undefined) { await this.once('POST', '/alert/dismiss', {}).catch(() => {}); throw new CheckError(`画面の中のダイアログ「${text}」が開きました（答えが決まっていないため、閉じました。先に t.answerDialog で答えを決めてください）`); }
      this.dialogTexts.push(text); await delay(DIALOG_MS); // 人がダイアログを見られるようにする
      if (typeof answer === 'string') await this.once('POST', '/alert/text', { text: answer });
      await this.once('POST', answer === false ? '/alert/dismiss' : '/alert/accept', {}); await delay(300);
    }
  }

  async launch({ url, area, headless = false }: Pick<AppStart, 'url' | 'area' | 'headless'>) {
    this.appUrl = url; this.headless = headless; this.area = area;
    this.release = await claim('simulator', '専用シミュレーター');
    this.device = await dedicatedDevice() ?? this.device; const { udid, state } = this.device; // 待っている間に、ほかの実行が終了させたかもしれない
    if (state !== 'Booted') { await simctl('boot', udid); this.booted = true; }
    await simctl('bootstatus', udid);
    if (!headless) await showSimulator(udid);
    // 開いたままのダイアログが残っていると、約10秒後に、次のセッションが巻き込まれて消える
    if (await stopLeftoverDriver()) await this.quitSafari();
    await this.startDriver();
    try {
      await this.openSession();
    } catch (e) {
      throw new AbortError(`シミュレーターの Safari を操作できません（${messageOf(e)}）`, [
        ...(/already paired/.test(messageOf(e)) ? ['ほかの WebDriver（safaridriver）が、このシミュレーターを使っています。それを終わらせてください'] : []),
        '設定場所: Mac の Safari > 設定 > デベロッパ >「リモートオートメーションを許可」',
        `シミュレーターの iOS（${this.device.runtime.split('.').pop()}）が、Mac の Safari より新しい世代だと操作できません`], 'preflight');
    }
    await this.calibrate();
  }

  private async startDriver() {
    const port = await freePort();
    this.driver = spawn('safaridriver', ['-p', String(port)], { stdio: 'ignore' });
    process.once('exit', this.killDriver); this.noted = true;
    await writeFile(await driverNote(), JSON.stringify({ pid: this.driver.pid, port, owner: process.pid }));
    this.base = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) { try { await this.api('GET', '/status'); break; } catch (e) { if (i > 50) throw e; await delay(100); } }
  }
  /** 終わるまで待つ。残った要求が、次のセッションに届かないように */
  private async stopDriver() {
    const d = this.driver; if (!d) return;
    await stopProcess((signal) => { d.kill(signal); }, () => d.exitCode === null && d.signalCode === null, d.pid);
    process.off('exit', this.killDriver); this.driver = undefined;
  }
  private async openSession() {
    // UDID を必ず指定する。省くと、普段使いのデバイスが起動されることがある
    const v = await this.api('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'Safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': this.device.udid, unhandledPromptBehavior: 'ignore' } } });
    this.session = v.sessionId;
  }
  /** ダイアログを開いたまま終えると、約10秒後に、次のセッションが巻き込まれて消える。閉じてから終えても、まれに残るので、Safari ごと終わらせる */
  private async endSession() {
    if (!this.session) return; let clean = false;
    // ページが固まっていると、答えが来ない
    const until = Date.now() + 10_000, ask = (method: string, route: string, body?: unknown, ms = until - Date.now()) => this.api(method, `/session/${this.session}${route}`, body, Math.max(1, Math.min(5000, ms)));
    for (let i = 0; Date.now() < until; i++) {
      try { await ask('POST', '/url', { url: 'about:blank' }); clean = i === 0; break; }
      catch (e) { if (!(e instanceof OpenDialog)) break; if (!await ask('POST', '/alert/dismiss', {}).then(() => true, (x) => /no such alert/.test(messageOf(x)))) break; }
    }
    // 終わったと確かめられないセッションは、ドライバーごと止める
    const ended = await ask('DELETE', '', undefined, 5000).then(() => true, () => false); this.session = '';
    if (clean && ended) return; this.stale = true; if (!ended) await this.stopDriver(); await this.quitSafari();
  }
  /** 保存データはセッションごとに分かれている。作り直せば、アプリのコードを動かさずに空の状態になる */
  override async clearOwnData() {
    this.answers = []; this.dialogTexts = []; await this.endSession(); if (this.stale) { await this.stopDriver(); await this.quitSafari(); } if (!this.driver) await this.startDriver();
    await this.openSession();
  }
  /** セッションの開始時は1つだけなので、増えていれば新しいタブが開いている */
  private async checkTabs() {
    const handles: string[] = await this.s('GET', '/window/handles');
    if (handles.length > 1) throw new CheckError('新しいタブが開きました（この版では、新しいタブの中を操作できません）');
  }
  async settle() {
    await this.pollDialog().catch((e) => { this.answers = []; throw e; }).finally(() => { this.dialogTexts = []; });
    const left = this.answers.length; this.answers = []; await this.checkTabs();
    if (left) throw new CheckError(`t.answerDialog で答えを決めたダイアログが、${left} 個開きませんでした`);
  }

  /** 製品とは別の、目印だけのページを撮影して、表示領域の位置を求めます。 */
  private async calibrate() {
    if (this.headless) return; // 枠を出さないので、ウィンドウの位置は要らない
    await this.s('POST', '/url', { url: MARKER_PAGE });
    // 開いた直後はツールバーを含む高さになるので、撮るたびに実際の大きさを読み直す
    await this.window.calibrate(async () => { const [width, height] = await this.s('POST', '/execute/sync', { script: 'const r = document.querySelector("div").getBoundingClientRect(); return [r.width, r.height]', args: [] }); return { x: MARKER_INSET, y: MARKER_INSET, width, height }; }, this.area);
  }
  override async recalibrate() { if (this.headless) return; if (this.window.ready) await this.window.keepIn(this.area); if (!this.window.ready) await this.calibrate(); }
  async toScreen(r: Rect) { return this.window.toScreen(r); }

  /** iframe に入っている間に、ほかの読み取り（伏せる値の確認など）が割り込まないようにする */
  private turn: Promise<unknown> = Promise.resolve();
  private alone<T>(work: () => Promise<T>): Promise<T> { const p = this.turn.then(work); this.turn = p.catch(() => {}); return p; }
  protected runInPage(args: Parameters<typeof inPage>): Promise<any> { return this.alone(() => this.runNow(args)); }
  private async enter(e: Element) { await this.s('POST', '/frame', { id: e }).catch((x) => { throw /no such|stale/.test(messageOf(x)) ? new BusyError() : x; }); }
  private async look(name: string) { return pick((await this.js(framesNamed, name) as [Element, boolean][]).map(([element, same]) => ({ element, same })), name)?.element; }
  /** 対象のある iframe に入り、その中での位置を渡して動かします。iframe の中でなければ、位置はそのまま */
  private inFrame<T>(p: Point, target: SurfaceTarget | undefined, work: (p: Point) => Promise<T>): Promise<T> {
    const { names, rest } = split(target); if (!names) return this.alone(() => work(p));
    return this.alone(async () => {
      try {
        for (const name of names) { const e = await this.look(name); if (!e) throw new BusyError(); await this.enter(e); }
        const [f, more]: Found[] = await this.js(inPage, 'find', rest); if (!f || more) throw new BusyError();
        return await work({ x: f.rect.x + f.rect.width / 2, y: f.rect.y + f.rect.height / 2 });
      } finally { await this.s('POST', '/frame', { id: null }).catch(() => {}); }
    });
  }
  private async runNow([op, target, arg]: Parameters<typeof inPage>) {
    if (op === 'find' || op === 'shows') await this.checkTabs();
    if (op === 'tapAt') return this.once('POST', '/execute/sync', { script: `return (${inPage}).apply(null, arguments)`, args: [op, target, arg] }).catch(async (e) => { if (!(e instanceof OpenDialog)) throw e; await this.pollDialog(); return true; }); // 押したことで開いた。もう一度は押さない
    const { names, rest } = split(target); const cursor = ['clearFocused', 'insertText', 'focused', 'paste'].includes(op);
    if (!names && !cursor) return this.js(inPage, op, target, arg);
    const at: Element[] = [];
    try {
      const enter = async (e: Element) => { at.push(e); await this.enter(e); };
      if (cursor) for (let e; (e = await this.js(() => { let a: any = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a?.tagName === 'IFRAME' ? a : null; }) as Element | null);) await enter(e);
      const look = (name: string) => this.look(name);
      for (const name of names ?? []) { const e = await look(name); if (!e) return op === 'find' ? [] : op === 'select' ? 'not-select' : false; await enter(e); }
      let out = await this.js(inPage, op, rest, arg);
      if (op === 'find') for (let i = names!.length - 1; i >= 0; i--) {
        // 出入りすると前の参照は使えなくなり、「親へ戻る」命令は入れ子でもいちばん外まで戻る。毎回、外側から入り直す
        await this.s('POST', '/frame', { id: null }); for (const name of names!.slice(0, i)) { const e = await look(name); if (!e) throw new BusyError(); await enter(e); }
        const e = await look(names![i]); if (!e) throw new BusyError(); const next: Found[] = []; for (const f of out as Found[]) next.push(lifted(f, await this.js(offsetIn, e, f.rect))); out = next; }
      return out;
    } finally { if (at.length) await this.s('POST', '/frame', { id: null }).catch(() => {}); }
  }
  /** 最後の手段の処理。Promise の答えも待つ */
  async evaluate(fn: Function, arg: unknown) {
    const r = await this.once('POST', '/execute/async', { script: `const done = arguments[arguments.length - 1]; Promise.resolve().then(() => (${sourceOf(fn)})(arguments[0])).then((value) => done({ value: value === undefined ? null : value }), (e) => done({ error: String(e) }));`, args: [arg ?? null] })
      .catch(async (e) => { if (!(e instanceof OpenDialog)) throw e; await this.pollDialog(); throw new CheckError('処理の中でダイアログが開いたため、処理の答えを受け取れませんでした'); });
    if (r.error) throw new Error(r.error); return r.value;
  }
  async open(url: string) { await this.s('POST', '/url', { url }); }
  async location(): Promise<string> { return this.s('GET', '/url'); }
  async back() { await this.s('POST', '/back', {}); }
  async reload() { await this.s('POST', '/refresh', {}); }
  /** safaridriver は、ページをスクロールした分だけタッチの位置を二重に差し引く。足し戻した位置を返す。範囲外になるなら null */
  private async place(points: Point[]) {
    const [sx, sy, w, h] = await this.s('POST', '/execute/sync', { script: 'return [scrollX, scrollY, innerWidth, innerHeight]', args: [] });
    const out = points.map(({ x, y }) => ({ x: Math.round(x + sx), y: Math.round(y + sy) })); return out.some((p) => p.x >= w || p.y >= h || p.x < 0 || p.y < 0) ? null : out;
  }
  private async finger(actions: object[], signal?: AbortSignal) {
    for (let i = 0; ; i++) {
      try { await this.s('POST', '/actions', { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions }] }); break; }
      // ページを開いた直後は、範囲内の位置でも断られることがある
      catch (e) { if (i >= 10 || !messageOf(e).startsWith('move target out of bounds')) throw e; await delay(200); if (signal?.aborted) throw new StopError(); }
    }
    // 同じ操作の中に pointerUp を書いても指が離れず、長押しになる。解放の命令なら離れる
    await this.s('DELETE', '/actions');
  }
  async tap(p: Point, signal?: AbortSignal) {
    const at = await this.place([p]); if (signal?.aborted) throw new StopError();
    // 範囲外になる場合は、ページの中でイベントを発生させて代える
    if (!at) { if (!await this.runInPage(['tapAt', undefined, p])) throw new CheckError('押す位置に、何もありませんでした'); return; }
    await this.finger([to(at[0]), DOWN], signal);
  }
  async doubleTap(p: Point) { const at = await this.place([p]); if (!at) throw FAR; await this.finger([to(at[0]), DOWN]); await this.finger([to(at[0]), DOWN]); }
  async longPress(p: Point, seconds: number) { const at = await this.place([p]); if (!at) throw FAR; await this.finger([to(at[0]), DOWN, { type: 'pause', duration: seconds * 1000 }]); }
  /** 折れた線は本物の指で、払う動きと、Safari がページを送り始める場所では、ページの中のイベントでなぞる。本物の指は、離した位置が pointerup に正しく伝わらない */
  async trace(points: Point[], fast = false) { await this.stroke(points, fast ? 6 : 12, fast, 0); }
  async drag(from: Point, target: Point) { await this.stroke([from, target], 16, false, 500); }
  private async stroke(points: Point[], n: number, fake: boolean, hold: number) {
    const path = dense(points, n), [a] = points; const far = (k: 'x' | 'y') => points.some((p) => Math.abs(p[k] - a[k]) > 5);
    const at = !fake && await this.js(staysPut, a.x, a.y, far('x'), far('y')) && await this.place([a, ...path]);
    if (at) return this.finger([to(at[0]), DOWN, ...(hold ? [{ type: 'pause', duration: hold }] : []), ...at.slice(1).map((q: Point) => to(q, 20))]);
    const ok = await this.s('POST', '/execute/async', { script: `(${fingerInPage}).apply(null, arguments)`, args: [[a, ...path], fake ? 12 : 20, hold] }); if (!ok) throw new CheckError('指を置く位置に、動かせるものがありませんでした（別のサイトの iframe の中は、なぞれません）');
  }
  /** 選択の画面を開かずに、欄へ直接渡す。開くと、OS の画面が残る */
  async attach(at: Point, files: string[], target?: SurfaceTarget) { await this.inFrame(at, target, (p) => this.give(p, files)); }
  private async give(p: Point, files: string[]) {
    const field: Element | null = await this.js((x: number, y: number) => {
      const e: any = document.elementFromPoint(x, y), c = e?.closest('label')?.control, is = (n: any) => n?.tagName === 'INPUT' && n.type === 'file'; const all = [...document.querySelectorAll('input[type=file]')]; return is(e) ? e : is(c) ? c : all.length === 1 ? all[0] : null;
    }, p.x, p.y);
    if (!field) throw new CheckError('ファイル選択欄を1つに決められません。ファイル選択欄（input type="file"）そのものか、そのラベルを指してください');
    if (files.length > 1 && !await this.js((e: any) => e.multiple, field)) throw new CheckError('この欄で選べるファイルは、1つだけです');
    await this.s('POST', `/element/${Object.values(field)[0]}/value`, { text: files.join('\n') });
  }
  async dropFiles(at: Point, files: string[], target?: SurfaceTarget) {
    const list = await Promise.all(files.map(async (f) => ({ name: path.basename(f), data: (await readFile(f)).toString('base64') })));
    const ok = await this.inFrame(at, target, (p) => this.js((x: number, y: number, list: { name: string; data: string }[]) => {
      let e: any = document.elementFromPoint(x, y); while (e?.shadowRoot) { const i = e.shadowRoot.elementFromPoint(x, y); if (!i || i === e) break; e = i; } if (!e || e.tagName === 'IFRAME') return false;
      const d = new DataTransfer(); for (const f of list) d.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name));
      for (const k of ['dragenter', 'dragover', 'drop']) e.dispatchEvent(new DragEvent(k, { dataTransfer: d, bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y })); return true;
    }, p.x, p.y, list)); if (!ok) throw new CheckError('ファイルを落とす位置に、何もありませんでした');
  }
  /** safaridriver のキー入力は、シミュレーターでは何も入らない。入力イベントを伴う編集命令で代える */
  async type(text: string) {
    if (!await this.runInPage(['insertText', undefined, text])) throw new CheckError('文字を入力できませんでした') /* 1文字ずつ来るので、伏せる値の一部でも、ここでは分からない */;
  }
  async screenshot() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-'));
    try { const f = path.join(dir, 's.png'); await simctl('io', this.device.udid, 'screenshot', f); return await readFile(f); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
  /** セッションごと作り直すので、個別には消さない */
  protected async clearCookies() {}
  async alive() { try { await this.once('GET', '/url'); return true; } catch (e) { return e instanceof OpenDialog; } }
  async close() {
    this.window.stop();
    await this.endSession().catch(() => {}); await this.stopDriver().catch(() => {});
    if (this.booted) await simctl('shutdown', this.device.udid).then(() => { this.stale = false; }, () => {});
    // 終わらせられなかったら、控えを残し、次に始めるときに終わらせる
    if (this.noted && !this.stale && !this.driver) await rm(await driverNote(), { force: true });
    await this.release?.();
  }
}
