import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appStorage, browserStorage, item } from '../../dist/index.js';
import { checkFeatures } from '../../dist/core/load.js';
import { checkTargets, destination } from '../../dist/core/targets.js';
import { AbortError } from '../../dist/core/errors.js';
import { FakeSurface, fakeUi, makeSession, results, session, tempDir } from '../helper.mjs';

const app = appStorage({ reason: 'テスト' }), web = browserStorage({ reason: 'テスト' });
const config = (targets, more = {}) => ({ name: 'x', storage: app, targets, ...more });
/** アプリそのものを動かす、にせの実行先 */
class FakeApp extends FakeSurface {
  view = 'electron'; begin = async (s) => { this.log.push(`begin ${s}`); }; halt = async () => { this.log.push('halt'); }; verifyIsolation = async () => { this.log.push('verify'); if (this.refuse?.()) throw new AbortError('普段の保存先です', [], 'safety'); };
  restart = async () => { this.log.push('restart'); }; key = async (k, m) => { this.log.push(`key ${[...m, k].join('+')}`); };
}
const run = async (t, items, surface, more) => { const dir = await tempDir(t); const ui = fakeUi(); const s = makeSession({ dir, config: { ...config({ dev: { kind: 'electron' }, other: { kind: 'electron', title: 'べつ' } }), timeout: 300, ...more }, categories: [{ id: '1', title: 'c', items }] }, ui, {}, { createSurface: () => surface }); t.after(() => s.close()); return { s, ui, dir }; };
const look = (id, o = {}) => item(id, '見る', o, async (t) => { await t.step('見る', '見える', () => t.see('押す')); });

test('targets の書き間違いを、起動の前に知らせる', () => {
  const bad = (targets, re, more) => assert.throws(() => checkTargets(config(targets, more)), re);
  bad({ a: { kind: 'x' } }, /kind は/); bad({ '1a': { kind: 'electron' } }, /英字で始まる/); bad({ a: { kind: 'electron', entry: '.', path: 'a.app' } }, /どちらか片方/); bad({ a: { kind: 'ios-app', path: 'a.ipa' } }, /\.app/); bad({ a: { kind: 'android-app', path: 'a.aab' } }, /\.apk/);
  bad({ a: { kind: 'chrome' } }, /開くアプリ/); bad({ a: { kind: 'electron', app: 'dev' } }, /設定の app にありません/); bad({}, /実行先がありません/); bad({ a: { kind: 'electron' } }, /両方は書けません/, { views: ['pc'] });
  bad({ a: { kind: 'electron' } }, /browserStorage は使えません/, { storage: web }); bad({ a: { kind: 'chrome', app: 'dev' } }, /appStorage は使えません/, { app: { dev: {} } });
  checkTargets(config({ a: { kind: 'electron' }, b: { kind: 'chrome', app: 'dev', storage: web } }, { app: { dev: {} } }));
});
test('targets がなければ、いままでの views と app のまま動く', () => {
  const d = destination({ name: 'x', app: { dev: {} }, storage: web }, { view: 'mobile', app: 'dev' }); assert.deepEqual([d.name, d.view, d.server, d.title], ['mobile', 'mobile', 'dev', 'モバイル表示']);
});
test('確かめてからアプリを閉じて消し、起動し直して、もう一度確かめる', async (t) => {
  const surface = new FakeApp(); const { s, ui } = await run(t, [look('1-1'), look('1-2', { start: 'x://y' })], surface);
  assert.deepEqual(ui.last?.choices ?? s.state.choices, s.state.choices); assert.deepEqual(s.state.choices.target.map((x) => x.label), ['dev（Electron）', 'べつ']);
  await s.handle({ type: 'start', selectors: ['all'] }); await ui.until((x) => x.phase === 'finished');
  assert.deepEqual(surface.log, ['launch', 'verify', 'halt', 'clear', 'begin /', 'verify', 'verify', 'verify', 'halt', 'clear', 'begin x://y', 'verify', 'verify']);
});
test('普段の保存先だと分かったら、閉じも消しもせずに中止する', async (t) => {
  const surface = new FakeApp({}); surface.refuse = () => true; const { s, ui } = await run(t, [look('1-1')], surface);
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'aborted'); assert.match(x.problem.message, /普段の保存先/); assert.deepEqual(surface.log, ['launch', 'verify']);
});
test('起動し直した後に普段の保存先へ変わったら、シナリオを始めない', async (t) => {
  const surface = new FakeApp(); let n = 0; surface.refuse = () => ++n === 2; const { s, ui } = await run(t, [look('1-1')], surface);
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'aborted'); assert.match(x.problem.message, /普段の保存先/); assert.equal(x.current.stepIndex, 0);
});
test('項目の途中で普段の保存先へ書いたら、合格にせず中止する', async (t) => {
  const surface = new FakeApp(); let n = 0; surface.refuse = () => ++n === 3; const { s, ui } = await run(t, [look('1-1'), look('1-2')], surface);
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'aborted'); assert.match(x.problem.message, /普段の保存先/); assert.notEqual(results(x)['1-1'], 'passed'); assert.ok(!surface.log.includes('restart'));
});
test('skipOn に、実行先の名前も種類も書ける', async (t) => {
  const { s, ui } = await run(t, [look('1-1', { skipOn: ['dev'] }), look('1-2', { skipOn: ['electron'] }), look('1-3', { skipOn: ['other'] })], new FakeApp());
  await s.handle({ type: 'start', selectors: ['all'] }); assert.deepEqual(results(await ui.until((x) => x.phase === 'finished')), { '1-1': 'skipped', '1-2': 'skipped', '1-3': 'passed' });
  const e = checkFeatures({ config: { ...config({ dev: { kind: 'electron' } }), features: [{ feature: 'f', spec: 's', items: ['1-1'] }] }, categories: [{ id: '1', title: 'c', items: [look('1-1', { skipOn: ['dve'] })] }] }).errors; assert.match(e.join(), /「dve」/);
});
test('開き直しとキーは実行先に届き、できない操作は理由を示して失敗する', async (t) => {
  const surface = new FakeApp(); const { s, ui } = await run(t, [item('1-1', 'x', async (t) => { await t.step('押す', '動く', async () => { await t.restart(); await t.key('Cmd+shift+S'); }); await t.step('長く押す', '動く', () => t.longPress('押す')); })], surface);
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'failed'); assert.ok(surface.log.includes('restart') && surface.log.includes('key Meta+Shift+S')); assert.match(x.problem.message, /この実行先では、長押しを使えません/);
});
test('画面越しにしか確かめられない保存先では、起動した後に確かめる', async (t) => {
  const seen = []; const storage = { kind: 'custom', name: 'x', env: { A: '1' }, open: async () => ({ dir: '', marker: 'm', env: { A: '1' }, browserOnly: false, readMarker: async () => 'm', seenByApp: async ({ screen }) => { seen.push(!!screen); return await screen.shows('押す') ? 'm' : 'ちがう'; }, reset: async () => { seen.push('reset'); } }) };
  const surface = new FakeApp(); surface.find = async (q) => (q.text ?? q.any) === '押す' ? [{ rect: { x: 1, y: 1, width: 9, height: 9 }, inView: true, disabled: false }] : [];
  const { s, ui } = await run(t, [look('1-1')], surface, { storage }); await s.handle({ type: 'start', selectors: ['all'] }); await ui.until((x) => x.phase === 'finished'); assert.deepEqual(seen, [true, 'reset']);
});
test('--view と --target の取り違えを知らせる', async (t) => {
  const dir = await tempDir(t); const p = { dir, config: config({ dev: { kind: 'electron' } }), categories: [] };
  assert.throws(() => makeSession(p, fakeUi(), { view: 'pc' }), /--view と --app は使えません/); assert.throws(() => makeSession(p, fakeUi(), { target: 'zzz' }), /実行先「zzz」/);
  assert.throws(() => makeSession({ ...p, config: { name: 'x', app: { dev: {} }, storage: web } }, fakeUi(), { target: 'dev' }), /targets がない/);
});
