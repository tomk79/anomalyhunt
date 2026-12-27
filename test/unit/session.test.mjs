import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { browserStorage, item } from '../../dist/index.js';
import { lockProject } from '../../dist/core/storage.js';
import { FakeSurface, fine, push, results, session, wait } from '../helper.mjs';

test('失敗したらその画面で止まり、やり直しも次へ進むこともできる', async (t) => {
  const { s, ui, surface } = await session(t, [push, fine]);
  await s.handle({ type: 'start', selectors: ['all'] }); const f = await ui.until((x) => x.phase === 'failed');
  assert.equal(f.current.id, '1-1'); assert.equal(f.current.expect, '変わる'); assert.match(f.problem.message, /変化/);
  const before = surface.log.length; await new Promise((r) => setTimeout(r, 200)); assert.equal(surface.log.length, before, '止まっている間は画面に触れない');
  surface.onTap = () => { surface.elements.変化 = {}; };
  await s.handle({ type: 'retry' }); await ui.until((x) => x.phase === 'finished'); assert.deepEqual(results(ui.last), { '1-1': 'passed', '1-2': 'passed' });
  delete surface.elements.変化; surface.onTap = undefined;
  await s.handle({ type: 'start', selectors: ['1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'next' });
  await ui.until((x) => x.phase === 'finished'); assert.deepEqual(results(ui.last), { '1-1': 'failed', '1-2': 'passed' });
});
test('1ステップ送りで1つずつ進み、終えると止まる', async (t) => {
  const { s, ui } = await session(t, [fine], { port: 4896 });
  await s.handle({ type: 'start', selectors: ['1-2'] }); await s.handle({ type: 'pause' });
  await s.handle({ type: 'step' }); await ui.until((x) => x.mode === 'pause' && x.current?.stepIndex === 1);
  await new Promise((r) => setTimeout(r, 300)); assert.equal(ui.last.current.stepIndex, 1);
  await s.handle({ type: 'step' }); await ui.until((x) => x.current?.stepIndex === 2); await s.handle({ type: 'stop' });
  assert.equal(ui.last.phase, 'idle'); assert.deepEqual(results(ui.last), { '1-2': 'stopped' });
});
test('接続先を確認できないと、操作もリセットもせずに中止する', async (t) => {
  let reset = 0; const storage = { kind: 'custom', name: 'x', env: {}, open: async () => ({ dir: '', marker: 'm', env: {}, browserOnly: false, readMarker: async () => 'm', seenByApp: async () => 'daily', reset: async () => { reset++; } }) };
  const { s, ui, surface } = await session(t, [fine], { config: { storage }, port: 4895 });
  await s.handle({ type: 'start', selectors: ['all'] }); const a = await ui.until((x) => x.phase === 'aborted');
  assert.match(a.problem.message, /何も消さずに中止/); assert.equal(reset, 0); assert.deepEqual(surface.log.filter((l) => l !== 'close'), []);
});
test('終了が重なっても、片付けが終わるまでどれも戻らない', async (t) => {
  const surface = new FakeSurface(); surface.close = async () => { await new Promise((r) => setTimeout(r, 400)); surface.log.push('close'); };
  const { s, ui, dir } = await session(t, [fine], { surface, port: 4890 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'running');
  void s.handle({ type: 'quit' }); await s.close(); assert.equal(surface.log.filter((l) => l === 'close').length, 1);
  await assert.rejects(fetch('http://127.0.0.1:4890/')); await assert.rejects(readFile(path.join(dir, '.anomalyhunt', 'run.lock')));
});
test('「始める」が続けて届いても、実行は1つだけ', async (t) => {
  const surface = new FakeSurface(); let now = 0, most = 0; const slow = surface.clearOwnData.bind(surface); surface.clearOwnData = async () => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 200)); await slow(); now--; };
  const { s, ui } = await session(t, [push, fine], { surface, port: 4889 }); surface.elements.変化 = {};
  for (const x of ['1-1', '1-2', '1-1', '1-2']) void s.handle({ type: 'start', selectors: [x] });
  await ui.until((x) => x.phase === 'finished'); assert.equal(most, 1); assert.deepEqual(results(ui.last), { '1-1': 'stopped', '1-2': 'passed' });
});
test('答えの返らない判定でも、制限時間と終了が効き、後から画面に触れない', async (t) => {
  let release; const surface = new FakeSurface();
  const hang = item('1-1', 'x', async (c) => { await c.step('待つ', '返る', async () => { await c.check('返る', () => new Promise((r) => { release = r; })); await c.tap('押す'); }); });
  const raw = item('1-3', 'x', async (c) => { await c.step('待つ', '返る', async () => { await new Promise((r) => { release = r; }); await c.tap('押す'); }); });
  const { s, ui } = await session(t, [hang, fine, raw], { surface, port: 4882 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed', 5000); assert.match(ui.last.problem.message, /返る/);
  await s.handle({ type: 'start', selectors: ['1-3'] }); await ui.until((x) => x.phase === 'running' && x.current?.stepIndex === 1); await new Promise((r) => setTimeout(r, 700));
  const began = Date.now(); await s.handle({ type: 'stop' }); assert.ok(Date.now() - began < 1000); assert.equal(ui.last.phase, 'idle');
  await s.handle({ type: 'start', selectors: ['1-2'] }); release(true); await ui.until((x) => x.phase === 'finished'); assert.equal(surface.log.filter((l) => l === 'tap').length, 1, '打ち切った項目は、もう押さない（1回は 1-2 の入力）');
});
test('項目の最後で1ステップ送りが止まったら、次の項目のリセットを始めない', async (t) => {
  const surface = new FakeSurface(); surface.elements.変化 = {}; const { s, ui } = await session(t, [push, fine], { surface, port: 4881 });
  await s.handle({ type: 'start', selectors: ['all'] }); await s.handle({ type: 'step' }); await ui.until((x) => x.mode === 'pause' && x.catalog[0].items[0].result === 'passed');
  const before = surface.log.length; await new Promise((r) => setTimeout(r, 400)); assert.equal(surface.log.length, before); assert.equal(ui.last.current.id, '1-1');
  await s.handle({ type: 'step' }); await ui.until((x) => x.mode === 'pause' && x.current.id === '1-2'); assert.equal(ui.last.current.stepIndex, 1); await s.handle({ type: 'resume' }); await ui.until((x) => x.phase === 'finished');
});
test('操作の途中で止めたら、終わるのを待ち、後から押さない', async (t) => {
  let clicks = 0, tapping = 0; const surface = new FakeSurface(); surface.tap = async (_p, signal) => { tapping++; await wait(500); if (signal.aborted) throw new Error('中断'); clicks++; };
  const { s, ui } = await session(t, [push, fine], { surface, port: 4879 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); while (!tapping) await wait(20);
  await s.handle({ type: 'stop' }); assert.equal(ui.last.phase, 'idle'); const log = surface.log.length; await wait(700); assert.equal(clicks, 0); assert.equal(surface.log.length, log);
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'finished'); assert.equal(clicks, 1); assert.equal(surface.log.filter((l) => l === 'launch').length, 1, '終わりを確かめられた画面は、そのまま使う');
});
test('終わらない操作が残った画面は、次の実行で使い回さない', async (t) => {
  let tapping = 0; const surface = new FakeSurface(); const tap = surface.tap.bind(surface); surface.tap = () => { if (tapping++) return tap(); return new Promise(() => {}); };
  const { s, ui } = await session(t, [push, fine], { surface, port: 4878 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); while (!tapping) await wait(20); await s.handle({ type: 'stop' });
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'finished'); assert.deepEqual(surface.log.filter((l) => ['launch', 'close'].includes(l)), ['launch', 'close', 'launch']);
});
test('時間切れのリセットや準備が終わるまで、次の実行も、ほかの起動も始めない', async (t) => {
  for (const [port, where] of [[4877, 'reset'], [4876, 'prepare']]) {
    let calls = 0, release; const slow = () => { calls++; return calls === 1 ? new Promise((r) => { release = r; }) : undefined; };
    const base = browserStorage({ reason: 'x' }); const storage = where === 'reset' ? { ...base, open: async (d) => ({ ...await base.open(d), reset: async () => slow() }) } : base;
    const it = where === 'prepare' ? item('1-2', 'x', { prepare: slow }, fine.run) : fine;
    const { s, ui, dir } = await session(t, [it], { config: { storage }, port, deps: { prepareLimit: 200 } });
    await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'aborted'); assert.match(ui.last.problem.message, /終わりませんでした/);
    await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'aborted' && /まだ終わっていない/.test(x.problem.message)); assert.equal(calls, 1);
    if (where === 'reset') {
      await s.close(); await assert.rejects(lockProject(dir), { kind: 'safety' });
      // こちらのプロセスが終わり、ロックが古くなっても、外部の処理は続いているかもしれない
      const lock = path.join(dir, '.anomalyhunt', 'run.lock'), note = path.join(dir, '.anomalyhunt', 'unfinished'); await writeFile(lock, '999999 old');
      const next = await session(t, [it], { config: { storage }, port: port - 100, dir }); await next.s.handle({ type: 'start', selectors: ['1-2'] }); const { problem } = await next.ui.until((x) => x.phase === 'aborted');
      assert.match(problem.message, /終わらないまま中断/); assert.ok(problem.hints.some((h) => h.includes(note))); assert.equal(calls, 1); assert.equal(next.surface.log.length, 0); assert.match(await readFile(note, 'utf8'), /リセット/);
      release(); for (let i = 0; i < 100 && await readFile(note).then(() => true, () => false); i++) await wait(50); await assert.rejects(readFile(note), { code: 'ENOENT' }, '終わったら印を消す'); await wait(50);
      await next.s.handle({ type: 'start', selectors: ['1-2'] }); await next.ui.until((x) => x.phase === 'finished'); await assert.rejects(readFile(note), { code: 'ENOENT' }); continue;
    }
    // 片付くのは、未完了の印のファイルを消し終えてから。決まった時間だけ待つと、混んでいるときに間に合わない
    release(); while (await readFile(path.join(dir, '.anomalyhunt', 'unfinished')).then(() => true, () => false)) await wait(10); await wait(50); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'finished'); assert.equal(calls, 2);
  }
});
test('時間切れの接続先の確認が終わるまで、次の実行を始めない', async (t) => {
  let looks = 0, release; const base = browserStorage({ reason: 'x' });
  const storage = { ...base, open: async (d) => { const o = await base.open(d); return { ...o, browserOnly: false, seenByApp: () => ++looks === 2 ? new Promise((r) => { release = () => r(o.marker); }) : Promise.resolve(o.marker) }; } };
  const { s, ui, dir } = await session(t, [fine], { config: { storage }, port: 4874, deps: { verifyLimit: 200 } });
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'aborted'); assert.match(ui.last.problem.message, /時間内に答えがありません/);
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'aborted' && /接続先の確認がまだ終わっていない/.test(x.problem.message)); assert.equal(looks, 2);
  release(); await wait(20); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'finished'); await s.close(); await (await lockProject(dir))();
});
test('準備が例外で終わったら、印を残さず、直してすぐやり直せる', async (t) => {
  let calls = 0; const it = item('1-2', 'x', { prepare: () => { if (!calls++) throw new Error('書き間違い'); } }, fine.run);
  const { s, ui, dir } = await session(t, [it], { port: 4873 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'aborted'); assert.match(ui.last.problem.message, /書き間違い/);
  await assert.rejects(readFile(path.join(dir, '.anomalyhunt', 'unfinished')), { code: 'ENOENT' }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'finished');
});
test('初回の確認が時間切れになったら、終わるまで、ほかの起動にも保存先を渡さない', async (t) => {
  let looks = 0, release; const base = browserStorage({ reason: 'x' });
  const storage = { ...base, open: async (d) => { const o = await base.open(d); return { ...o, browserOnly: false, seenByApp: () => ++looks === 1 ? new Promise((r) => { release = () => r(o.marker); }) : Promise.resolve(o.marker) }; } };
  const o = { config: { storage }, deps: { verifyLimit: 200 } }; const a = await session(t, [fine], { ...o, port: 4872 }); const b = await session(t, [fine], { ...o, port: 4870, dir: a.dir });
  const start = (x) => x.s.handle({ type: 'start', selectors: ['1-2'] });
  await start(a); await a.ui.until((x) => x.phase === 'aborted'); assert.match(a.ui.last.problem.message, /時間内に答えがありません/);
  await start(b); await b.ui.until((x) => x.phase === 'aborted'); assert.match(b.ui.last.problem.message, /すでに動いています/); assert.equal(looks, 1); assert.equal(b.surface.log.length, 0);
  release(); await wait(50); await start(b); await b.ui.until((x) => x.phase === 'finished'); await b.s.close(); await start(a); await a.ui.until((x) => x.phase === 'finished');
});
