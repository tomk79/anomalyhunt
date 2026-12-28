import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appStorage, browserStorage, item } from '../../dist/index.js';
import { checkFeatures } from '../../dist/core/load.js';
import { checkTargets, destination } from '../../dist/core/targets.js';
import { AbortError } from '../../dist/core/errors.js';
import { FakeSurface, fakeUi, freePort, makeSession, results, session, tempDir } from '../helper.mjs';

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
  const { s, ui } = await run(t, [look('1-1')], surface, { storage }); await s.handle({ type: 'start', selectors: ['all'] }); await ui.until((x) => x.phase === 'finished'); assert.deepEqual(seen, [true, 'reset', true]);
});
test('消した後に普段の接続先へ戻るアプリでは、シナリオを始めずに中止する', async (t) => {
  const surface = new FakeApp(); let cleared = false; const clear = surface.clearOwnData.bind(surface); surface.clearOwnData = async () => { cleared = true; await clear(); };
  const storage = { kind: 'custom', name: 'x', env: {}, open: async () => ({ dir: '', marker: 'm', env: {}, browserOnly: false, readMarker: async () => 'm', reset: async () => {}, seenByApp: async ({ screen }) => { await screen.shows('押す'); if (!cleared) return 'm'; await screen.restart(); return '普段の接続先'; } }) };
  const { s, ui } = await run(t, [look('1-1')], surface, { storage }); await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'aborted');
  assert.match(x.problem.message, /シナリオを始めずに中止/); assert.doesNotMatch(x.problem.message, /何も消さずに/); assert.equal(x.current.stepIndex, 0); assert.ok(!surface.log.includes('restart'), '初めて起動したときの画面を失わせない');
});
test('fileStorage の確認は、初期データを置いた後には繰り返さない', async (t) => {
  let looks = 0; const storage = { kind: 'file', name: 'x', env: {}, open: async () => ({ dir: '', marker: 'm', env: {}, browserOnly: false, readMarker: async () => 'm', reset: async () => {}, seenByApp: async ({ screen }) => { await screen.shows('押す'); looks++; return 'm'; } }) };
  const { s, ui } = await run(t, [look('1-1')], new FakeApp(), { storage }); await s.handle({ type: 'start', selectors: ['all'] }); await ui.until((x) => x.phase === 'finished'); assert.equal(looks, 1);
});
test('ドラッグは、移動先も1つに決まり、画面に入ってから動かす', async (t) => {
  const at = (y, more = {}) => ({ rect: { x: 0, y, width: 20, height: 20 }, inView: true, disabled: false, ...more });
  const go = async (places, onReveal = () => {}) => {
    const surface = new FakeApp(); const drags = []; surface.find = async (q) => places[q.any] ?? []; surface.reveal = async (q) => onReveal(q.any, places); surface.drag = async (a, b) => { drags.push([a.y, b.y]); };
    const { s, ui } = await run(t, [item('1-1', 'x', async (t) => { await t.step('動かす', '動く', () => t.drag('元', '先')); })], surface, { timeout: 1500 }); await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => ['finished', 'failed'].includes(v.phase)); return { drags, x };
  };
  const two = await go({ 元: [at(100)], 先: [at(200), at(300)] }); assert.deepEqual(two.drags, []); assert.match(two.x.problem.message, /「先」が 2 個あり/);
  const scrolled = await go({ 元: [at(500)], 先: [at(900, { inView: false, offscreen: true })] }, (_k, p) => { p.元 = [at(100)]; p.先 = [at(500)]; }); assert.equal(scrolled.x.phase, 'finished', scrolled.x.problem?.message); assert.deepEqual(scrolled.drags, [[110, 510]], 'スクロールした後の位置で動かす');
  const far = await go({ 元: [at(100)], 先: [at(900, { inView: false, offscreen: true })] }, (k, p) => { p.元 = [at(100, { inView: k === '元', offscreen: k !== '元' })]; p.先 = [at(500, { inView: k === '先', offscreen: k !== '先' })]; }); assert.deepEqual(far.drags, []); assert.match(far.x.problem.message, /同時に画面に収まりません/);
  const over = await go({ 元: [at(100)], 先: [at(200, { coveredBy: 'つまみ', disabled: true })] }); assert.deepEqual(over.drags, [[110, 210]], '重なっていても、離す場所には使える');
  const large = await go({ 元: [at(100)], 先: [at(200, { inView: false })] }, () => { throw new Error('スクロールしない'); }); assert.deepEqual(large.drags, [[110, 210]], '画面より大きい場所にも離せる');
  const lost = await go({ 元: [at(-500, { inView: false, offscreen: true })], 先: [at(200)] }); assert.deepEqual(lost.drags, []); assert.match(lost.x.problem.message, /「元」までスクロールできません/);
});
test('スクロールしても画面の外にあるものは押さず、画面より大きいものは、中心が見えていれば押す', async (t) => {
  for (const [offscreen, phase, taps] of [[true, 'failed', 0], [false, 'finished', 1]]) {
    const surface = new FakeApp(); surface.elements = { 部品: { inView: false, offscreen } }; const { s, ui } = await run(t, [item('1-1', 'x', async (t) => { await t.step('押す', '動く', () => t.tap('部品')); })], surface, { timeout: 1000 });
    await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => ['finished', 'failed'].includes(v.phase)); assert.equal(x.phase, phase, x.problem?.message); assert.equal(surface.log.filter((l) => l === 'tap').length, taps); if (offscreen) assert.match(x.problem.message, /「部品」までスクロールできません/);
  }
});
test('開発サーバーを使うアプリでも、画面越しの確認は起動した後に行い、URL での確認は起動の前にも行う', async (t) => {
  const make = (seenByApp) => ({ kind: 'custom', name: 'x', env: {}, open: async () => ({ dir: '', marker: 'm', env: {}, browserOnly: false, readMarker: async () => 'm', seenByApp, reset: async () => {} }) });
  const go = async (port, seenByApp) => { const url = `http://127.0.0.1:${port}/`; const surface = new FakeApp(); const find = surface.find.bind(surface); surface.find = (q) => find(q.text ? { any: q.text } : q); const { s, ui } = await run(t, [look('1-1')], surface, { app: { dev: { url, command: `node -e "require('http').createServer((q,r)=>r.end('z')).listen(${port},'127.0.0.1')"` } }, targets: { dev: { kind: 'electron', app: 'dev' } }, storage: make(seenByApp) }); await s.handle({ type: 'start', selectors: ['all'] }); return { surface, last: await ui.until((x) => ['finished', 'aborted'].includes(x.phase)) }; };
  const a = await go(await freePort(), async ({ screen }) => await screen.shows('押す') ? 'm' : 'ちがう'); assert.equal(a.last.phase, 'finished', a.last.problem?.message);
  const b = await go(await freePort(), async ({ url }) => (await fetch(url)).text()); assert.equal(b.last.phase, 'aborted'); assert.ok(!b.surface.log.includes('launch'));
});
test('起動し直しでつまずいたときの、アプリの出力からも、伏せた値を消す', async (t) => {
  const surface = new FakeApp(); surface.restart = async () => { throw new AbortError('起動せずに終わりました ひみつの言葉', ['出力: ひみつの言葉 が不正です']); };
  const { s, ui } = await run(t, [item('1-1', 'x', async (t) => { await t.step('入れる', '残る', async () => { await t.fill('欄', 'ひみつの言葉', { secret: true }); await t.restart(); }); })], surface);
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'aborted'); assert.match(x.problem.hints[0], /出力: （伏せた値）/); assert.doesNotMatch(JSON.stringify(ui.states), /ひみつの言葉/);
});
test('次の項目の準備でつまずいたときも、前の項目で伏せた値を出さない', async (t) => {
  const surface = new FakeApp(); let n = 0; const begin = surface.begin; surface.begin = async (s) => { if (++n === 2) throw new AbortError('起動せずに終わりました', ['ひみつの言葉']); return begin(s); };
  const { s, ui } = await run(t, [item('1-1', 'x', async (t) => { await t.step('入れる', '残る', () => t.fill('欄', 'ひみつの言葉', { secret: true })); }), look('1-2')], surface);
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'aborted'); assert.deepEqual(x.problem.hints, ['（伏せた値）']);
});
test('前の項目で伏せた値が、別の項目の失敗の文や、終わるときの知らせに出ない', async (t) => {
  const surface = new FakeApp(); surface.close = async () => '書き換わりました（/x/ひみつの言葉.txt）'; const { s, ui } = await run(t, [item('1-1', 'x', async (t) => { await t.step('入れる', '残る', () => t.fill('欄', 'ひみつの言葉', { secret: true })); }), item('1-2', 'y', async (t) => { await t.step('見る', '違う', () => t.seeValue('欄', 'べつ')); })], surface);
  const said = []; t.mock.method(console, 'error', (x) => said.push(x));
  await s.handle({ type: 'start', selectors: ['all'] }); const x = await ui.until((v) => v.phase === 'failed'); assert.match(x.problem.message, /（伏せた値）/); await s.close();
  assert.deepEqual(said, ['書き換わりました（/x/（伏せた値）.txt）']); assert.doesNotMatch(JSON.stringify(ui.states), /ひみつの言葉/);
});
test('--view と --target の取り違えを知らせる', async (t) => {
  const dir = await tempDir(t); const p = { dir, config: config({ dev: { kind: 'electron' } }), categories: [] };
  assert.throws(() => makeSession(p, fakeUi(), { view: 'pc' }), /--view と --app は使えません/); assert.throws(() => makeSession(p, fakeUi(), { target: 'zzz' }), /実行先「zzz」/);
  assert.throws(() => makeSession({ ...p, config: { name: 'x', app: { dev: {} }, storage: web } }, fakeUi(), { target: 'dev' }), /targets がない/);
});
