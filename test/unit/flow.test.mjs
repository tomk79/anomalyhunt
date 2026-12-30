import assert from 'node:assert/strict';
import test from 'node:test';
import { item } from '../../dist/index.js';
import { summarize } from '../../dist/core/summary.js';
import { FakeSurface, drive, fine, freePort, results, session } from '../helper.mjs';

const run = async (t, items, how) => { const x = await session(t, items, { port: await freePort() }); Object.assign(x.s.how, how); await x.s.handle({ type: 'start', selectors: ['all'] }); await x.s.done(); return x; };
const step = (f) => (c) => c.step('a', 'b', () => f(c));

test('確かめられないと分かった項目は、理由を残して対象外にし、次へ進む', async (t) => {
  const { s, ui } = await run(t, [
    item('1-1', 'x', step(async (c) => { await c.tap('押す'); await c.skip('カメラがありません'); await c.see('ない'); })),
    item('1-2', 'x', step((c) => c.check('判定の中', () => c.skip('権限がありません')))),
    item('1-3', 'x', { prepare: ({ skip }) => skip('ファイルがありません') }, step((c) => c.see('押す'))),
    item('1-4', 'x', step((c) => c.see('押す'))),
  ]);
  assert.equal(s.state.phase, 'finished', s.state.problem?.message); assert.deepEqual(results(s.state), { '1-1': 'skipped', '1-2': 'skipped', '1-3': 'skipped', '1-4': 'passed' });
  assert.deepEqual(ui.last.outcome.notes.map((n) => n.message), ['カメラがありません', '権限がありません', 'ファイルがありません']); assert.match(ui.last.outcome.text, /^成功 1・対象外 3（/); assert.equal(ui.last.outcome.none, false);
  assert.match(summarize([...s.reports.values()], s.project.categories), /確かめなかった項目:\n {2}1-1 {2}カメラがありません/);
  const d = drive(new FakeSurface()); await assert.rejects(d.t.skip(' '), /理由/);
});
test('対象外の理由にも、伏せた値は出さない', async (t) => {
  const { s } = await run(t, [item('1-1', 'x', step(async (c) => { await c.fill('欄', 'himitsu', { secret: true }); await c.skip('himitsu では入れません'); }))]);
  assert.equal(s.reports.get('1-1').message, '（伏せた値） では入れません');
});
test('画面が要る項目は、画面を出さない実行では、アプリに触れずに対象外にする', async (t) => {
  const it = item('1-1', 'x', { attended: true }, step((c) => c.tap('押す')));
  const { s, ui, surface } = await run(t, [it], { headless: true }); assert.deepEqual(results(s.state), { '1-1': 'skipped' }); assert.deepEqual(surface.log, []);
  assert.equal(ui.last.outcome.none, true); assert.match(summarize([...s.reports.values()], s.project.categories), /1件も動かしていません/);
  const shown = await run(t, [it]); assert.deepEqual(results(shown.s.state), { '1-1': 'passed' });
});
test('結果のまとめは、終わったときだけ出し、次を始めると消す', async (t) => {
  const { s, ui } = await run(t, [fine]); assert.match(ui.last.outcome.text, /^成功 1（/); assert.deepEqual(ui.last.outcome.notes, []);
  ui.states.length = 0; await s.handle({ type: 'start', selectors: ['1-2'] }); await s.done(); assert.equal(ui.states.find((x) => x.phase === 'preparing').outcome, undefined);
});
