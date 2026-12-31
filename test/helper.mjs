import { createServer } from 'node:net';
import { rmSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { browserStorage, category, item } from '../dist/index.js';
import { createContext } from '../dist/core/context.js';
import { Gate, MAX_SPEED } from '../dist/core/gate.js';
import { Session } from '../dist/session.js';

export const SAMPLE = path.join(import.meta.dirname, '..', 'sample');
export async function tempDir(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-test-')));
  // Windows では、中で動いているプログラムがあると消せない。ここで失敗すると、残りの片付けが動かないので、終わるときにもう一度消す
  t.after(() => rm(dir, { recursive: true, force: true }).catch(() => { process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 一時フォルダなので、残ってもよい */ } }); }));
  return dir;
}
/** パネルの代わり。状態の履歴と、枠の位置を残します。 */
export function fakeUi(area = { x: 0, y: 30, width: 1500, height: 1000 }) {
  const ui = { states: [], frames: [], waiters: [], area: () => area, frame: (r) => { ui.frames.push(r); },
    state: (s) => { ui.last = structuredClone(s); ui.states.push(ui.last); ui.waiters = ui.waiters.filter((w) => !w(ui.last)); },
    until: (test, ms = 60_000) => new Promise((resolve, reject) => {
      if (ui.last && test(ui.last)) return resolve(ui.last);
      const timer = setTimeout(() => reject(new Error(`状態が変わりません: ${JSON.stringify({ ...ui.last, catalog: undefined, choices: undefined })}`)), ms);
      ui.waiters.push((s) => test(s) && (clearTimeout(timer), resolve(s), true));
    }) };
  return ui;
}
export const results = (s) => Object.fromEntries(s.catalog.flatMap((c) => c.items).filter((i) => i.result).map((i) => [i.id, i.result]));

/** どこにもつながない、にせの画面。値は elements で決めます。 */
export class FakeSurface {
  view = 'pc'; isolated = true; log = []; elements = { 押す: {}, 欄: { value: '' } };
  constructor(o = {}) { Object.assign(this, o); }
  async preflight() {} async launch() { this.log.push('launch'); } async close() { this.log.push('close'); }
  async open(u) { this.log.push(`open ${new URL(u).pathname}`); } async back() {} async reload() {} async recalibrate() {} async settle() {}
  async find(t) { const e = this.elements[t.any ?? t.label ?? t.name]; return e ? [{ rect: { x: 10, y: 10, width: 50, height: 20 }, inView: true, disabled: false, ...e }] : []; }
  async reveal() {} async tap() { this.log.push('tap'); this.onTap?.(); } async clearFocused() { this.elements.欄.value = ''; }
  async type(c) { this.elements.欄.value += c; } async select() {} async shows(x) { return x.some((s) => (this.visible ?? '').includes(s)); } async screenshot() { return Buffer.from('png'); }
  async toScreen(r) { return r; } async clearOwnData() { this.log.push('clear'); } async alive() { return true; }
}
export function makeSession(project, ui, options, deps, how) { const s = new Session(project, ui, options, deps, how); s.gate.setSpeed(4); return s; }
export const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** にせの画面と、応答するだけのアプリで動かす実行役 */
export async function session(t, items, { surface = new FakeSurface(), config = {}, deps = {}, port = 4897, dir } = {}) {
  // 動いている間にフォルダを消さないように、先に閉じる
  let s; t.after(() => s?.close()); dir ??= await tempDir(t); const ui = fakeUi();
  const app = { command: `node -e "require('http').createServer((q,r)=>r.end()).listen(${port},'127.0.0.1')"`, url: `http://127.0.0.1:${port}/` };
  s = makeSession({ dir, config: { name: 'x', app: { dev: app }, storage: browserStorage({ reason: 'テスト' }), timeout: 300, ...config }, categories: [category('1', 'c', items)] }, ui, {}, { createSurface: () => surface, ...deps });
  return { s, ui, dir, surface };
}
export const push = item('1-1', '押す', async (t) => { await t.step('押す', '変わる', async () => { await t.tap('押す'); await t.see('変化'); }); });
export const fine = item('1-2', '見る', async (t) => { await t.step('見る', '見える', () => t.see('押す')); await t.step('入れる', '入る', async () => { await t.fill('欄', 'あい'); await t.seeValue('欄', 'あい'); }); });
/** 画面だけを差し替えて、t を直接動かす */
export function drive(surface, o = {}) {
  const gate = new Gate(); gate.setSpeed(MAX_SPEED); const ops = [], steps = [];
  const c = createContext({ surface, gate, timeout: 300, env: { target: 'x', view: 'pc', services: {}, url: 'http://127.0.0.1:1/' }, ...o,
    hooks: { onStep: (a, b, n, byHand) => steps.push([a, b, n, byHand]), onOperation: (x, refined) => { if (refined) ops.pop(); ops.push(x); }, frame: () => {} } });
  return { ...c, ops, steps, step: (f) => c.guard(() => c.t.step('操作', '結果', f)) };
}
