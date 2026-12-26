import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Rect } from '../types.js';
import { AbortError, BusyError, CheckError, StopError, delay, isAlive, messageOf } from '../core/errors.js';
import { canCaptureScreen, captureWindow, findMarker, listWindows, run, WindowTracker } from '../platform/mac.js';
import { inPage } from './in-page.js';
import { WebSurface } from './web-surface.js';

/** この名前のデバイスだけを使います。ほかのデバイスには触れません。 */
export const DEVICE_NAME = 'Anomaly Hunt';
/** 目印は大きいほど、縮尺を正確に求められる。fixed にすると、Safari がツールバーまで同じ色に染める */
const MARKER_INSET = 30;
const MARKER_PAGE = `data:text/html,${encodeURIComponent(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>位置合わせ</title><style>body{margin:0;background:#fff}div{position:absolute;inset:${MARKER_INSET}px;background:#f0f}</style><div></div>`)}`;
/** 撮影してよいのは、シミュレーターを映すアプリのウィンドウだけ。題名だけで探すと、無関係なウィンドウまで撮ってしまう */
const SIMULATOR_APPS = ['Device Hub', 'DeviceHub', 'Simulator'];
const exists = (p: string) => access(p).then(() => true, () => false);
const simctl = async (...args: string[]) => (await run('xcrun', ['simctl', ...args], { timeout: 180_000, maxBuffer: 32 << 20 })).stdout;

interface Device { udid: string; name: string; state: string; isAvailable: boolean; runtime: string }
export async function dedicatedDevice(): Promise<Device | undefined> {
  const { devices } = JSON.parse(await simctl('list', 'devices', '-j')) as { devices: Record<string, Omit<Device, 'runtime'>[]> };
  return Object.entries(devices).flatMap(([runtime, ds]) => ds.map((d) => ({ ...d, runtime }))).find((d) => d.name === DEVICE_NAME && d.isAvailable);
}

/** 専用デバイスを作ります。人かエージェントが、コマンドで明示したときだけ呼ばれます。 */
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

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

/** 前回の異常終了で残った safaridriver があると、新しいセッションを作れない。控えと一致する、自分が起動したものだけを止める */
const DRIVER_NOTE = path.join(os.tmpdir(), 'anomalyhunt-safaridriver.json');
async function stopLeftoverDriver() {
  try {
    const { pid, port, owner } = JSON.parse(await readFile(DRIVER_NOTE, 'utf8')) as { pid: number; port: number; owner: number };
    const { stdout } = await run('ps', ['-o', 'command=', '-p', String(pid)]);
    if (stdout.trim().endsWith(`safaridriver -p ${port}`)) {
      if (owner !== process.pid && isAlive(owner)) throw new AbortError('専用シミュレーターを、ほかの異変探しテストが使っています', [`先に、動いているほうを閉じてください（PID ${owner}）`], 'preflight');
      process.kill(pid); await delay(500); }
  } catch (e) { if (e instanceof AbortError) throw e; /* 控えがないか、すでに終わっている */ }
  await rm(DRIVER_NOTE, { force: true });
}

/** 専用シミュレーターの Safari。macOS 付属の safaridriver で操作します。 */
export class IosSimulatorSurface extends WebSurface {
  readonly view = 'ios';
  private driver?: ChildProcess;
  private base = '';
  private session = '';
  private device!: Device;
  private booted = false;
  private killDriver = () => { this.driver?.kill(); };
  private tracker?: WindowTracker;
  /** ウィンドウの左上を基準にした、表示領域の位置と縮尺 */
  private map?: { x: number; y: number; scale: number; width: number; height: number };

  async preflight() {
    try { await simctl('help'); } catch { throw new AbortError('iOS シミュレーターを使えません', ['Xcode をインストールし、一度起動してください', '設定場所: Xcode > Settings > Locations > Command Line Tools'], 'preflight'); }
    const device = await dedicatedDevice();
    if (!device) throw new AbortError(`専用のシミュレーター「${DEVICE_NAME}」がありません`, ['次のコマンドで作れます: npx anomalyhunt simulator create', '普段お使いのシミュレーターは使いません'], 'preflight');
    this.device = device;
    if (!await canCaptureScreen()) throw new AbortError('「画面収録」の権限が必要です（押す場所の枠を、シミュレーターに重ねる位置を求めるため）', ['設定場所: システム設定 > プライバシーとセキュリティ > 画面収録とシステムオーディオ録音', 'このコマンドを実行しているターミナル（またはエディタ）を許可し、開き直してください'], 'preflight');
  }

  private async api(method: string, route: string, body?: unknown): Promise<any> {
    const res = await fetch(this.base + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const { value } = await res.json() as { value: any };
    if (!res.ok) {
      if (value?.error === 'unexpected alert open') throw new CheckError(`ダイアログ「${value.data?.text ?? ''}」が開きました（この版では操作できません）`);
      // 切り替えの途中は、文書がまだないという JavaScript のエラーになる
      if (route.endsWith('/execute/sync') && /navigat|document|frame/i.test(value?.message ?? '') && value?.error !== 'no such window') throw new BusyError();
      throw new Error(`${value?.error ?? res.status}: ${value?.message ?? ''}`);
    }
    return value;
  }
  private s(method: string, route: string, body?: unknown) { return this.api(method, `/session/${this.session}${route}`, body); }

  async launch({ url }: { url: string; area: Rect }) {
    this.appUrl = url;
    const { udid, state } = this.device;
    if (state !== 'Booted') { await simctl('boot', udid); this.booted = true; }
    await simctl('bootstatus', udid);
    await this.showWindow();
    await stopLeftoverDriver();
    const port = await freePort();
    this.driver = spawn('safaridriver', ['-p', String(port)], { stdio: 'ignore' });
    process.once('exit', this.killDriver);
    await writeFile(DRIVER_NOTE, JSON.stringify({ pid: this.driver.pid, port, owner: process.pid }));
    this.base = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) { try { await this.api('GET', '/status'); break; } catch (e) { if (i > 50) throw e; await delay(100); } }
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

  private async openSession() {
    // UDID を必ず指定する。省くと、普段使いのデバイスが起動されることがある
    const v = await this.api('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'Safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': this.device.udid } } });
    this.session = v.sessionId;
  }
  /** 保存データはセッションごとに分かれている。作り直せば、アプリのコードを動かさずに空の状態になる */
  override async clearOwnData() {
    await this.s('DELETE', '').catch(() => {});
    this.session = '';
    await this.openSession();
  }
  /** セッションの開始時は1つだけなので、増えていれば新しいタブが開いている */
  private async checkTabs() {
    const handles: string[] = await this.s('GET', '/window/handles');
    if (handles.length > 1) throw new CheckError('新しいタブが開きました（この版では、新しいタブの中を操作できません）');
  }
  async settle() {
    await this.checkTabs();
    const text = await this.s('GET', '/alert/text').catch(() => null);
    if (text === null) return;
    await this.s('POST', '/alert/dismiss', {}).catch(() => {});
    throw new CheckError(`ダイアログ「${text}」が開きました（この版では操作できないため、閉じました）`);
  }

  private async showWindow() {
    const dev = (await run('xcode-select', ['-p'])).stdout.trim();
    const hub = path.join(dev, '..', 'Applications', 'DeviceHub.app');
    // Xcode 27 以降は DeviceHub、それより前は Simulator.app
    if (await exists(hub)) await run('open', [`devices://device/open?id=${this.device.udid}`]);
    else await run('open', ['-a', path.join(dev, 'Applications', 'Simulator.app'), '--args', '-CurrentDeviceUDID', this.device.udid]);
  }

  /** 製品とは別の、目印だけのページを撮影して、表示領域の位置を求めます。 */
  private async calibrate() {
    await this.s('POST', '/url', { url: MARKER_PAGE });
    for (let i = 0; i < 30; i++) {
      await delay(300);
      // 開いた直後はツールバーを含む高さになるので、撮るたびに実際の大きさを読み直す
      const [mw, mh] = await this.s('POST', '/execute/sync', { script: 'const r = document.querySelector("div").getBoundingClientRect(); return [r.width, r.height]', args: [] });
      // 手前にあるウィンドウから順に並んでいる
      const windows = (await listWindows()).filter((w) => SIMULATOR_APPS.includes(w.owner) && w.title.includes(DEVICE_NAME) && w.bounds.width > 100);
      for (const w of windows) {
        const img = await captureWindow(w.id).catch(() => null); if (!img) continue;
        const m = findMarker(img, mw / mh); if (!m) continue;
        // 起動の直後は、ウィンドウの大きさが後から変わる。落ち着くまで確定しない
        await delay(700);
        const later = (await listWindows()).find((x) => x.id === w.id)?.bounds;
        if (later?.width !== w.bounds.width || later.height !== w.bounds.height) break;
        const px = img.width / w.bounds.width; const scale = (m.width / mw + m.height / mh) / 2 / px;
        this.map = { x: m.x / px - MARKER_INSET * scale, y: m.y / px - MARKER_INSET * scale, scale, width: w.bounds.width, height: w.bounds.height };
        if (this.tracker?.window.id !== w.id) { this.tracker?.stop(); this.tracker = new WindowTracker(w); }
        this.tracker.bounds = later;
        return;
      }
    }
    throw new AbortError('シミュレーターのウィンドウの位置を求められませんでした', [`「${DEVICE_NAME}」のウィンドウが、最小化されずに画面に出ているかを確かめてください`, 'ウィンドウに「Connecting display...」と出たまま変わらないときは、Device Hub を強制終了してから、もう一度実行してください'], 'preflight');
  }
  override async recalibrate() {
    const b = this.tracker?.bounds;
    if (!this.map || !b || b.width !== this.map.width || b.height !== this.map.height) await this.calibrate();
  }
  async toScreen(r: Rect) {
    const b = this.tracker?.bounds; const m = this.map;
    // 大きさが変わると縮尺が分からない。誤った場所を指すより、出さない
    if (!b || !m || b.width !== m.width || b.height !== m.height) return null;
    return { x: b.x + m.x + r.x * m.scale, y: b.y + m.y + r.y * m.scale, width: r.width * m.scale, height: r.height * m.scale };
  }

  protected async runInPage(args: Parameters<typeof inPage>) { if (args[0] === 'find' || args[0] === 'shows') await this.checkTabs(); return this.s('POST', '/execute/sync', { script: `return (${inPage}).apply(null, arguments)`, args }); }
  async open(url: string) { await this.s('POST', '/url', { url }); }
  async back() { await this.s('POST', '/back', {}); }
  async reload() { await this.s('POST', '/refresh', {}); }
  async tap({ x, y }: { x: number; y: number }, signal?: AbortSignal) {
    // safaridriver は、ページをスクロールした分だけタッチの位置を二重に差し引く。足し戻すと範囲外になる場合は、
    // ページの中でイベントを発生させて代える
    const [sx, sy, w, h] = await this.s('POST', '/execute/sync', { script: 'return [scrollX, scrollY, innerWidth, innerHeight]', args: [] });
    if (signal?.aborted) throw new StopError();
    if (x + sx >= w || y + sy >= h) {
      if (!await this.runInPage(['tapAt', undefined, { x, y }])) throw new CheckError('押す位置に、何もありませんでした');
      return;
    }
    const press = { type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [{ type: 'pointerMove', duration: 0, x: Math.round(x + sx), y: Math.round(y + sy), origin: 'viewport' }, { type: 'pointerDown', button: 0 }] };
    for (let i = 0; ; i++) {
      try { await this.s('POST', '/actions', { actions: [press] }); break; }
      // ページを開いた直後は、範囲内の位置でも断られることがある
      catch (e) { if (i >= 10 || !messageOf(e).startsWith('move target out of bounds')) throw e; await delay(200); if (signal?.aborted) throw new StopError(); }
    }
    // 同じ操作の中に pointerUp を書いても指が離れず、長押しになる。解放の命令なら離れる
    await this.s('DELETE', '/actions');
  }
  /** safaridriver のキー入力は、シミュレーターでは何も入らない。入力イベントを伴う編集命令で代える */
  async type(text: string) {
    if (!await this.runInPage(['insertText', undefined, text])) throw new CheckError(`「${text}」を入力できませんでした`);
  }
  async screenshot() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-'));
    try { const f = path.join(dir, 's.png'); await simctl('io', this.device.udid, 'screenshot', f); return await readFile(f); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
  /** セッションごと作り直すので、個別には消さない */
  protected async clearCookies() {}
  async alive() { try { await this.s('GET', '/url'); return true; } catch { return false; } }
  async close() {
    this.tracker?.stop();
    if (this.session) await this.s('DELETE', '').catch(() => {});
    if (this.driver) { this.killDriver(); process.off('exit', this.killDriver); await rm(DRIVER_NOTE, { force: true }); }
    if (this.booted) await simctl('shutdown', this.device.udid).catch(() => {});
  }
}
