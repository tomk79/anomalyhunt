import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { IosAppTarget, Rect } from '../types.js';
import { AbortError, CheckError, delay, messageOf } from '../core/errors.js';
import { claim } from '../platform/claim.js';
import { run } from '../platform/mac.js';
import { Rpc } from '../platform/rpc.js';
import { buildTool } from '../platform/tools.js';
import { dedicatedDevice, freePort, showSimulator, simctl, simulatorPreflight, simulatorWindow, type Device } from './ios-simulator.js';
import { NativeSurface } from './native-surface.js';
import type { AppStart, Found } from './surface.js';
import { webRoles } from './ios-web.js';
import { nest, type UiNode } from './tree.js';

/** 操作役の記録を置く、一時フォルダの名前の始まり */
const RESULTS = 'anomalyhunt-ios-runner-';

/** 専用シミュレーターに入れたアプリ（Capacitor・React Native・ネイティブ）。XCUITest で操作します。 */
export class IosAppSurface extends NativeSurface {
  readonly view = 'ios-app';
  private device!: Device; private booted = false; private runner?: ChildProcess; private rpc!: Rpc; private socket?: Socket; private app = ''; private id = '';
  private window = simulatorWindow(); private release?: () => Promise<void>; private log = '';
  private results = '';
  private kill = () => { this.socket?.destroy(); this.runner?.kill('SIGKILL'); this.forget(); };
  private forget() { if (this.results) try { rmSync(this.results, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 次に始めるときに消す */ } }
  constructor(private target: IosAppTarget, private dir: string) { super(); }

  async preflight() { this.device = await simulatorPreflight(); }
  async launch(options: AppStart) {
    this.options = options; const { udid } = this.device;
    this.app = path.resolve(this.dir, this.target.path);
    this.id = (await run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(this.app, 'Info.plist')]).catch(() => { throw new AbortError(`アプリがありません: ${this.app}`, ['targets の path と build を確かめてください', 'シミュレーター用（iphonesimulator）にビルドした .app を指定します']); })).stdout.trim();
    this.release = await claim('simulator', '専用シミュレーター');
    this.device = await dedicatedDevice() ?? this.device; // 待っている間に、ほかの実行が終了させたかもしれない
    const xcode = (await run('xcodebuild', ['-version'])).stdout;
    const tool = await buildTool(this.dir, 'ios', xcode, async (src, out) => {
      // xcodebuild はプロジェクトの隣に書き込む。入れた先（node_modules）を変えないように、写してから使う
      const copy = path.join(out, 'src'); await cp(src, copy, { recursive: true });
      await run('xcodebuild', ['build-for-testing', '-project', path.join(copy, 'Runner.xcodeproj'), '-scheme', 'Runner', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', path.join(out, 'work'), `SYMROOT=${path.join(out, 'products')}`], { timeout: 300_000, maxBuffer: 64 << 20 });
      for (const d of ['work', 'src']) await rm(path.join(out, d), { recursive: true, force: true });
    });
    if (this.device.state !== 'Booted') { await simctl('boot', udid); this.booted = true; } await simctl('bootstatus', udid); await showSimulator(udid);
    await this.startRunner(tool, udid);
    await this.calibrate();
    await simctl('install', udid, this.app);
    await this.begin('/');
  }
  private async startRunner(tool: string, udid: string) {
    const products = path.join(tool, 'products'); const plan = (await readdir(products)).find((f) => f.endsWith('.xctestrun')); if (!plan) throw new AbortError('画面の操作役のビルドが壊れています', [`このフォルダを削除して、もう一度実行してください: ${tool}`], 'preflight');
    const port = await freePort(), token = randomUUID();
    // xcodebuild が残す記録には、入力した文字が含まれうる。強制終了などで残った分も、始める前に消す（端末は独占しているので、使用中のものはない）
    for (const f of await readdir(os.tmpdir())) if (f.startsWith(RESULTS)) await rm(path.join(os.tmpdir(), f), { recursive: true, force: true }).catch(() => {});
    const results = this.results = await mkdtemp(path.join(os.tmpdir(), RESULTS));
    this.runner = spawn('xcodebuild', ['test-without-building', '-xctestrun', path.join(products, plan), '-destination', `platform=iOS Simulator,id=${udid}`, '-resultBundlePath', path.join(results, 'r.xcresult'), '-derivedDataPath', path.join(results, 'd')], { env: { ...process.env, TEST_RUNNER_AH_PORT: String(port), TEST_RUNNER_AH_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [this.runner.stdout!, this.runner.stderr!]) s.on('data', (d) => { this.log = (this.log + d).slice(-3000); });
    process.once('exit', this.kill);
    for (const until = Date.now() + 120_000; ;) {
      if (this.runner.exitCode !== null || Date.now() > until) throw new AbortError('シミュレーターの中で、画面の操作役を起動できませんでした', [this.log.trim().split('\n').filter((l) => /error|fail/i.test(l)).slice(-4).join('\n'), 'もう一度実行しても続くときは、専用のシミュレーターを終了してから試してください'], 'preflight');
      const s = await new Promise<Socket | null>((r) => { const c = connect(port, '127.0.0.1', () => r(c)); c.once('error', () => r(null)); });
      if (s) { this.socket = s; this.rpc = new Rpc(s, s, token); if (await this.rpc.call('ping', {}, 20_000).then(() => true, () => false)) return; s.destroy(); }
      await delay(250);
    }
  }
  private async calibrate() { await this.window.calibrate(async () => { const [x, y, width, height, sw, sh] = await this.rpc.call<number[]>('marker'); return { x, y, width, height, screen: [sw, sh] }; }); }
  override async recalibrate() { if (!this.window.ready) await this.calibrate(); }
  private ask<T = any>(op: string, args: object = {}) { return this.rpc.call<T>(op, { app: this.id, ...args }); }

  protected async startApp(start: string) {
    await this.ask('launch', { env: { ...this.options.env, ...this.target.env, ANOMALYHUNT: '1' }, args: this.target.args ?? [] });
    if (start !== '/') await this.open(start);
  }
  async open(url: string) {
    if (!/^[a-z][\w+.-]*:/i.test(url)) throw new CheckError('アプリの中の場所は、アプリが受け付ける URL（例: myapp://notes/1）で書いてください');
    const before = (await this.ask<UiNode[]>('tree')).length; await simctl('openurl', this.device.udid, url);
    // 「アプリで開きますか」と OS が尋ねることがある。人の操作ではないので、ここで答える
    for (let i = 0; i < 8; i++) {
      const roots = await this.ask<UiNode[]>('tree'); if (roots.length <= before) { await delay(200); continue; }
      const buttons: UiNode[] = []; const go = (n: UiNode) => { if (n.role === 'button') buttons.push(n); n.children.forEach(go); }; go(roots.at(-1)!);
      const b = buttons.at(-1); if (b) { const [x, y, w, h] = b.rect; await this.ask('tap', { x: x + w / 2, y: y + h / 2 }); } return;
    }
  }
  async verifyIsolation() { if ((await dedicatedDevice())?.udid !== this.device.udid) throw new AbortError('専用のシミュレーターだと確認できないため、何も消さずに中止しました', [], 'safety'); }
  protected override async leave() { await this.ask('home'); await delay(1000); }
  async halt() { await this.ask('terminate'); }
  /** 専用シミュレーターの中の、このアプリだけを入れ直す。キーチェーンは、アプリを消しても残るので別に消す */
  async clearOwnData() {
    const { udid } = this.device;
    await simctl('uninstall', udid, this.id); await simctl('keychain', udid, 'reset'); await simctl('privacy', udid, 'reset', 'all', this.id).catch(() => {});
    await simctl('install', udid, this.app);
  }
  protected async tree() { const roots = await this.inFront(() => this.ask<UiNode[]>('tree')); return roots.map((r) => nest(webRoles(r))); }
  async tap(p: { x: number; y: number }, signal?: AbortSignal) { this.notYet(signal); await this.ask('tap', p); }
  async longPress(p: { x: number; y: number }, seconds: number) { await this.ask('press', { ...p, seconds }); }
  async drag(from: { x: number; y: number }, to: { x: number; y: number }) { await this.ask('drag', { ...from, toX: to.x, toY: to.y, hold: 0.6 }); }
  protected async scroll(from: { x: number; y: number }, to: { x: number; y: number }) { await this.ask('drag', { ...from, toX: to.x, toY: to.y, hold: 0.02 }); }
  async type(text: string) { await this.ask('type', { text }); }
  async key(key: string, modifiers: string[]) { if (modifiers.length || key !== 'Enter') throw new CheckError('iOS のアプリで送れるキーは Enter だけです'); await this.type('\n'); }
  async clearFocused(found?: Found) {
    if (!found) return; const value = found.value ?? ''; const { x, y, width, height } = found.rect;
    if (!value && !found.secret) return;
    // 文字の途中にカーソルがあると、後ろが残る。欄の右端を押して末尾へ移す
    await this.ask('tap', { x: x + width - 6, y: y + height - Math.min(10, height / 2) });
    await this.ask('clear', { count: found.secret ? 64 : [...value].length });
  }
  protected override async pickWheel(text: string) { return this.ask<boolean>('wheel', { text }).catch(() => false); }
  async toScreen(r: Rect) { return this.window.toScreen(r); }
  async screenshot() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-'));
    try { const f = path.join(dir, 's.png'); await simctl('io', this.device.udid, 'screenshot', f); return await readFile(f); } finally { await rm(dir, { recursive: true, force: true }); }
  }
  async alive() { return this.rpc.alive && this.rpc.call('ping', {}, 5000).then(() => true, () => false); }
  async close() {
    this.window.stop(); process.off('exit', this.kill);
    if (this.rpc?.alive) await this.ask('terminate').catch((e) => messageOf(e));
    this.socket?.end(); const r = this.runner;
    if (r && r.exitCode === null) { for (let i = 0; i < 50 && r.exitCode === null; i++) await delay(100); if (r.exitCode === null) { r.kill('SIGKILL'); await delay(300); } }
    this.forget();
    if (this.booted) await simctl('shutdown', this.device.udid).catch(() => {});
    await this.release?.();
  }
}
