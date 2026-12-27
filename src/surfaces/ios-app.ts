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
import { run, userTemp } from '../platform/mac.js';
import { Rpc } from '../platform/rpc.js';
import { buildTool } from '../platform/tools.js';
import { dedicatedDevice, freePort, showSimulator, simctl, simulatorPreflight, simulatorWindow, type Device } from './ios-simulator.js';
import { NativeSurface } from './native-surface.js';
import type { AppStart, Found } from './surface.js';
import { webRoles } from './ios-web.js';
import { nest, showsInTree, textOf, webDialog, type TreeFound, type UiNode } from './tree.js';

/** iOS は、空の欄の値として、プレースホルダーを返すことがある。区別できないものに印を付け、入力欄に順番を振る */
export function markFields(roots: UiNode[]): UiNode[] {
  const all: UiNode[] = []; const go = (n: UiNode) => { if (['textbox', 'searchbox'].includes(n.role)) all.push(n); n.children.forEach(go); }; roots.forEach(go);
  all.forEach((n, i) => {
    n.order = [i, all.length]; if (!n.value || n.value !== n.placeholder) return;
    // 伏せた欄に入っている値は、伏せ字だけになる
    n.vague = !n.secret || /^•+$/.test(n.value); n.value = '';
  });
  return roots;
}
/** 絵文字などは、いくつもの符号で1文字になり、1回の Backspace で消える。多く送ると、空になった後にも届く。足りない分は、読み直してから送る */
const letters = new Intl.Segmenter('ja', { granularity: 'grapheme' });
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
    const temp = await userTemp();
    for (const f of await readdir(temp)) if (f.startsWith(RESULTS)) await rm(path.join(temp, f), { recursive: true, force: true }).catch(() => {});
    const results = this.results = await mkdtemp(path.join(temp, RESULTS));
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
    if (await this.ask<boolean>('open', { url })) return;
    await simctl('openurl', this.device.udid, url);
    // iOS 16.3 までは「アプリで開きますか」と OS が尋ねる。人の操作ではないので、ここで答える。ほかのダイアログ（写真の許可など）は、シナリオに任せる
    for (let i = 0; i < 8; i++) {
      const alert = (await this.ask<UiNode[]>('tree')).find((r) => r.role === 'dialog' && /で開きますか|^Open in /.test(textOf(r))); if (!alert) { await delay(200); continue; }
      const buttons: UiNode[] = []; const go = (n: UiNode) => { if (n.role === 'button') buttons.push(n); n.children.forEach(go); }; go(alert);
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
  protected async tree() { const roots = await this.inFront(() => this.ask<UiNode[]>('tree')); return markFields(roots).map((r) => nest(webRoles(r))); }
  async tap(p: { x: number; y: number }, signal?: AbortSignal) { this.notYet(signal); await this.ask('tap', p); }
  async longPress(p: { x: number; y: number }, seconds: number) { await this.ask('press', { ...p, seconds }); }
  async drag(from: { x: number; y: number }, to: { x: number; y: number }) { await this.ask('drag', { ...from, toX: to.x, toY: to.y, hold: 0.6 }); }
  protected async scroll(from: { x: number; y: number }, to: { x: number; y: number }) { await this.ask('drag', { ...from, toX: to.x, toY: to.y, hold: 0.02 }); }
  /** 空かどうかを区別できないまま、文字を入れ始めた欄 */
  private vague?: UiNode;
  async type(text: string) {
    await this.ask('type', { text }); const was = this.vague; this.vague = undefined; if (!was) return;
    // 1文字入れると区別できる。前の値に付け足されていたら、消して入れ直す。空の欄に Backspace を送ると、宛先やタグを消すアプリがある
    const n = await this.again(was), v = [...n.value ?? ''], old = [...was.placeholder ?? ''];
    const added = v.length === old.length + 1 && (was.secret || v.some((c, i) => c === text && v.toSpliced(i, 1).join('') === was.placeholder));
    if (added) { await this.erase(n); await this.ask('type', { text }); return; }
    // 文字数の制限などで受け付けられないと、値が変わらず、まだ区別できない
    if (was.placeholder !== text && (n.vague || v.join('').includes(was.placeholder!))) throw new CheckError('プレースホルダーと同じ値が入っているかを区別できないため、前の値を消せたかを確かめられません');
  }
  /** 同じ入力欄を読み直す。キーボードや拡大で位置は動くので、順番で見分ける */
  private async again(was: UiNode): Promise<UiNode> {
    let hit: UiNode | undefined; const go = (n: UiNode) => { if (n.order && n.order.join() === was.order?.join() && !!n.secret === !!was.secret && n.id === was.id) hit = n; n.children.forEach(go); };
    (await this.tree()).forEach(go); if (!hit) throw new CheckError('入力欄の、前の値が消えたかを確かめられませんでした'); return hit;
  }
  /** 欄を空にします。金額の欄の「0」のように、空にならない作りの欄では、それ以上減らなくなるまで消します */
  private async erase(n: UiNode) {
    for (let last = ''; n.value && n.value !== last;) {
      last = n.value; const [x, y, w, h] = n.rect; await this.ask('tap', { x: x + w - 6, y: y + h - Math.min(10, h / 2) });
      await this.ask('clear', { count: [...letters.segment(last)].length }); n = await this.again(n);
    }
    if (n.secret && n.value) throw new CheckError('パスワード欄の、前の値を消せませんでした');
    return n;
  }
  async key(key: string, modifiers: string[]) { if (modifiers.length || key !== 'Enter') throw new CheckError('iOS のアプリで送れるキーは Enter だけです'); await this.type('\n'); }
  async clearFocused(found?: Found, next = '') {
    this.vague = undefined; if (!found) return; let n = (found as TreeFound).node;
    if (n.vague) {
      // 区別のために文字を入れたり消したりすると、宛先やタグを変えるアプリがある
      if (!next) throw new CheckError('プレースホルダーと同じ値が入っているかを区別できないため、欄を空にできません。はじめから空なら、この操作は要りません');
      this.vague = n; return;
    }
    n = await this.erase(n);
  }
  protected override async pickWheel(text: string) { return this.ask<boolean>('wheel', { text }).catch(() => false); }
  async toScreen(r: Rect) { return this.window.toScreen(r); }
  /** 画像には画面全体が写るので、シートや警告の後ろと、アプリに重なる OS の表示（通知など）も確かめる。確かめられなければ、見えているとみなす */
  override async shows(texts: string[]) { try { const all = await this.ask<UiNode[] | null>('screen'), roots = await this.tree(); if (!all) return true; const seen = [...roots, ...all.map((r) => webRoles(r))]; return webDialog(seen) || showsInTree(seen, texts); } catch { return true; } }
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
