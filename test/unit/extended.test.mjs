import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { appStorage, category, fileStorage, item } from '../../dist/index.js';
import { checkFeatures, selectItems } from '../../dist/core/load.js';
import { summarize } from '../../dist/core/summary.js';
import { assertRunnable, browserFor, checkTargets, destination } from '../../dist/core/targets.js';
import { UsualData } from '../../dist/platform/snapshot.js';
import { sourceOf } from '../../dist/surfaces/chromium.js';
import { MacAppSurface } from '../../dist/surfaces/mac-app.js';
import { plainUrls } from '../../dist/core/urls.js';
import { drive, FakeSurface, fakeUi, makeSession, results, tempDir } from '../helper.mjs';

const none = async () => {};
const native = (o = {}) => new FakeSurface({ begin: async function (start, launch) { this.log.push(`begin ${start} ${JSON.stringify(launch ?? null)}`); }, halt: async function () { this.log.push('halt'); }, verifyIsolation: async function () { this.log.push('verify'); }, ...o });

test('項番は、書いたとおりのものを優先し、なければ 0 の付き方だけが違うものに当たる', () => {
  const cs = [category('03', 'a', [item('03-01', 'x', none), item('03-02', 'x', { manual: true }, none)]), category('4', 'b', [item('4-1', 'x', none)]), category('5', 'c', [item('5-1', 'x', { manual: true }, none)])];
  const ids = (...s) => selectItems(cs, s).map((i) => i.id);
  assert.deepEqual(ids('3'), ['03-01']); assert.deepEqual(ids('3-1'), ['03-01']); assert.deepEqual(ids('04'), ['4-1']); assert.throws(() => ids('30')); assert.throws(() => ids('3-10'));
  assert.deepEqual(ids(), ['03-01', '4-1'], 'manual は全件に含めない'); assert.deepEqual(ids('all'), ['03-01', '4-1']); assert.deepEqual(ids('03-02'), ['03-02']); assert.deepEqual(ids('3-2'), ['03-02']);
  assert.deepEqual(ids('5'), ['5-1'], 'すべて manual のカテゴリは、名指しすれば動かす'); assert.deepEqual(ids('3'), ['03-01'], '混ざっているカテゴリでは含めない'); assert.throws(() => selectItems([cs[2]], []), /manual/);
  const two = [category('3', 'a', [item('3-1', 'x', none)]), category('03', 'b', [item('03-1', 'y', none)])]; assert.deepEqual(selectItems(two, ['3']).map((i) => i.id), ['3-1']); assert.throws(() => selectItems(two, ['003']), /2 個/);
});
test('処理の実行は、値を返して操作として残し、判定の中では静かに動く。check が注意する', async () => {
  const s = new FakeSurface({ n: 0, evaluate: async function (f, a) { this.n++; return f(a); } }); const { step, ops, t } = drive(s);
  await step(async () => { assert.equal(await t.evaluate('足す', (x) => x + 1, 2), 3); await t.check('3 回目で満たす', async () => (await t.evaluate('数える', () => s.n)) >= 4); });
  assert.deepEqual(ops, ['足す（処理の実行）']); await assert.rejects(step(() => t.evaluateMain('x', none)), /メインプロセス.*使えません/);
  const slow = drive(new FakeSurface({ evaluate: () => new Promise(() => {}) })); await assert.rejects(slow.step(() => slow.t.evaluate('遅い', none, undefined, { timeout: 50 })), /「遅い」.*0\.05 秒/);
  const it = item('1-1', 'x', async (t) => { await t.evaluate('x', () => 1); }), main = item('1-2', 'x', async (t) => { await t.evaluateMain('x', () => 1); });
  const { warnings } = checkFeatures({ dir: '', config: { name: 'x', features: [{ feature: 'a', items: ['1-1', '1-2'], spec: 's' }] }, categories: [category('1', 'c', [it, main])] });
  assert.ok(warnings.some((w) => w.includes('1-1') && w.includes('t.evaluate '))); assert.ok(warnings.some((w) => w.includes('1-2') && w.includes('t.evaluateMain ')));
});
test('判定ごとの制限時間を使い、人の操作を待つステップでは長く待つ', async () => {
  const s = new FakeSurface(); const { step, t, steps, guard } = drive(s);
  await assert.rejects(step(() => t.see('ない', { timeout: 60 })), /0\.06 秒待ちました/); await assert.rejects(step(() => t.see('ない')), /0\.3 秒待ちました/);
  setTimeout(() => { s.elements.済 = {}; }, 600); await guard(() => t.byHand('指で触る', '済が出る', () => t.see('済'), { timeout: 3000 })); assert.deepEqual(steps.at(-1), ['指で触る', '済が出る', 3, true]);
  await assert.rejects(step(() => t.see('ない')), /0\.3 秒/, '次のステップでは、元に戻る');
  const alone = drive(new FakeSurface(), { attended: false }); await assert.rejects(alone.guard(() => alone.t.byHand('a', 'b', none)), /人の操作を待てません/);
});
test('いまの位置への入力は、普通の欄だと確かめられたときだけ値を見せる', async () => {
  let now = { secret: false }; const s = new FakeSurface({ focused: async () => now }); const { step, t, ops, secretTexts } = drive(s);
  await step(async () => { await t.tap('欄'); await t.type('見せる'); }); assert.equal(s.elements.欄.value, '見せる'); assert.match(ops.at(-1), /「見せる」/);
  await step(() => t.type('abc', { secret: true })); assert.match(ops.at(-1), /伏せて/);
  now = null; await step(() => t.type('hunter2')); assert.match(ops.at(-1), /伏せて/); now = { secret: true }; await step(() => t.paste === undefined || t.type('hunter3')); assert.deepEqual([...secretTexts], ['abc', 'hunter2', 'hunter3']);
  now = { secret: false }; await step(async () => { await t.fill('欄', 'hunter4', { secret: true }); await t.type('hunter5'); }); assert.ok(secretTexts.has('hunter5'), '伏せると決めた欄に続けて打った分も伏せる');
  const got = []; const android = drive(new FakeSurface({ insert: async (c) => { got.push(c); }, insertEnd: async () => { got.push('終わり'); } })); await android.step(() => android.t.type('いう')); assert.deepEqual(got, ['い', 'う', '終わり']);
});
test('途中で止めても、替えたキーボードを戻し終えるまで待つ', async () => {
  const log = []; let c; const s = new FakeSurface({ insert: async () => { log.push('入れる'); setTimeout(() => { log.push(c.end().then((ok) => log.push(`終わり ${ok}`)) && '止める'); }, 10); await new Promise((r) => setTimeout(r, 60)); }, insertEnd: async () => { await new Promise((r) => setTimeout(r, 60)); log.push('戻す'); } });
  c = drive(s); await assert.rejects(c.step(() => c.t.type('いう')), { name: 'StopError' }); await new Promise((r) => setTimeout(r, 20)); assert.deepEqual(log, ['入れる', '止める', '戻す', '終わり true']);
});
test('いまの位置に伏せて打った後は、欄が形を変えて見せる値も、失敗の理由に出さない', async () => {
  const s = new FakeSurface({ focused: async () => ({ secret: false }) }); const { step, t } = drive(s); await step(async () => { await t.tap('欄'); await t.type('ab'); });
  await assert.rejects(step(() => t.seeValue('欄', 'x')), /「ab」です/); await step(() => t.type('1234', { secret: true })); s.elements.欄.value = '12-34'; await assert.rejects(step(() => t.seeValue('欄', 'x')), (e) => /伏せています/.test(e.message) && !/12-34/.test(e.message));
  // 空にしようとして、前の値が残ったとき
  const kept = new FakeSurface({ clearFocused: async () => {} }); kept.elements.欄.value = 'hunter2'; const one = drive(kept); await one.step(() => one.t.fill('欄', '', { secret: true })); await assert.rejects(one.step(() => one.t.seeValue('欄', '')), (e) => /伏せています/.test(e.message) && !/hunter2/.test(e.message));
  // 一緒に動かすアプリに出たときも、パスワード欄に打ったときも同じ
  const other = new FakeSurface(); other.elements.欄.value = '12-34'; const two = drive(new FakeSurface({ focused: async () => ({ secret: true }) }), { instances: { 相手: { surface: other, url: '' } } }); await two.step(() => two.t.type('1234'));
  await assert.rejects(two.step(() => two.t.app('相手').seeValue('欄', 'x')), (e) => /伏せています/.test(e.message) && !/12-34/.test(e.message));
});
test('失敗の理由に出す URL から、トークンなどが入る部分を除く', () => {
  assert.equal(plainUrls('https://u:p@a.test:8/b/c?token=x#y fetch "http://a.test/d?k=1" と app://z/q?k=2'), 'https://a.test:8/b/c fetch "http://a.test/d" と app://z/q');
  for (const q of ["a'b", 'a`b', 'a（b', 'a」b']) assert.equal(plainUrls(`http://a.test/d?k=${q} だめ`), 'http://a.test/d だめ');
  assert.equal(plainUrls('Failed to parse URL from https://user:pa?ss@a.test/x'), 'Failed to parse URL from https://…');
});
test('全体が画面に入っているか、有効か無効かを確かめる', async () => {
  const s = new FakeSurface(); s.elements.端 = { inView: false }; s.elements.灰 = { disabled: true }; const { step, t } = drive(s);
  await step(async () => { await t.seeInView('押す'); await t.seeEnabled('押す'); await t.seeDisabled('灰'); });
  await assert.rejects(step(() => t.seeInView('端')), /画面の中に入っていません/); await assert.rejects(step(() => t.seeEnabled('灰')), /無効になっています/); await assert.rejects(step(() => t.seeDisabled('押す')), /無効になっていません/); await assert.rejects(step(() => t.seeDisabled('ない')), /見つかりません/);
});
test('できない操作は、理由と次にすることを伝える', async () => {
  const { step, t } = drive(new FakeSurface());
  for (const f of [() => t.hover('押す'), () => t.rightClick('押す'), () => t.doubleTap('押す'), () => t.swipe('押す', 'left'), () => t.draw('押す', [[0, 0], [1, 1]]), () => t.paste('x'), () => t.window({ title: 'x' }), () => t.setWindow({ x: 1 }), () => t.seeWindow({ x: 1 }), () => t.answerDialog(true), () => t.seeDialog('x'), () => t.route('x', 'abort')]) await assert.rejects(step(f), /skipOn/);
  await assert.rejects(step(() => t.device.home()), /ios-app と android-app/); assert.throws(() => t.device.app('x'), /ios-app/); assert.throws(() => t.app('相手'), /instances/);
  await assert.rejects(drive(new FakeSurface()).t.see('押す'), /t\.step/);
});
test('線と払う動きを、対象の中の位置に直す', async () => {
  const got = []; const { step, t } = drive(new FakeSurface({ trace: async (p, fast) => { got.push([p, fast]); } })); // 対象は 10,10 から 50×20
  await step(async () => { await t.draw('押す', [[0, 0], [0.5, 0.5], [1, 1]]); await t.swipe('押す', 'left', 100); await t.swipe('押す', 'down'); });
  assert.deepEqual(got[0], [[{ x: 11, y: 11 }, { x: 35, y: 20 }, { x: 59, y: 29 }], undefined]); assert.deepEqual(got[1], [[{ x: 55, y: 20 }, { x: -45, y: 20 }], true]); assert.deepEqual(got[2], [[{ x: 35, y: 12 }, { x: 35, y: 212 }], true]);
  await assert.rejects(step(() => t.draw('押す', [[0, 0]])), /2つ以上/); await assert.rejects(step(() => t.draw('押す', [[0, 0], [2, 0]])), /0 から 1/); await assert.rejects(step(() => t.swipe('押す', '左')), /向き/);
});
test('ファイルの場所は設定のフォルダを基準にし、ないものは操作の前に知らせる', async (t0) => {
  const dir = await tempDir(t0); await writeFile(path.join(dir, 'a.png'), 'x'); const got = []; const s = new FakeSurface({ attach: async (_p, f) => { got.push(f); }, dropFiles: async (_p, f) => { got.push(f); }, paste: async (c) => { got.push(c); }, focused: async () => null });
  const { step, t, ops } = drive(s, { dir }); await step(async () => { await t.attach('押す', 'a.png'); await t.dropFiles('押す', ['a.png']); await t.paste({ files: 'a.png' }); });
  assert.deepEqual(got, [[path.join(dir, 'a.png')], [path.join(dir, 'a.png')], { files: [{ name: 'a.png', type: 'image/png', base64: 'eA==' }] }]); assert.match(ops[0], /「押す」で、「a\.png」を選ぶ/); await assert.rejects(step(() => t.attach('押す', 'b.png')), /ファイルがありません/);
});
test('ダイアログの文言は開いた順に確かめ、ウィンドウは1つに決まるまで待つ', async () => {
  const s = new FakeSurface({ dialogTexts: [], answers: [], answerDialog: function (a) { this.answers.push(a); }, wins: 2, useWindow: async function (w) { this.which = w; return w ? this.wins : 1; } }); const { step, t, ops } = drive(s);
  await step(async () => { await t.answerDialog(true); s.dialogTexts.push('消しますか？', '本当に？'); await t.seeDialog('消しますか'); await t.seeDialog('本当に'); }); assert.deepEqual(s.answers, [true]);
  await assert.rejects(step(() => t.seeDialog('x')), /開きません/); s.dialogTexts.push('別'); await assert.rejects(step(() => t.seeDialog('x')), /「別」/);
  await assert.rejects(step(() => t.window({ title: 'メモ' })), /2 個/); s.wins = 1; await step(async () => { await t.window({ title: 'メモ' }, '付箋'); await t.tap('押す'); }); assert.equal(ops.at(-1), '［付箋］「押す」を押す');
  await step(async () => { await t.window(); await t.tap('押す'); }); assert.equal(s.which, undefined); assert.equal(ops.at(-1), '「押す」を押す'); await assert.rejects(step(() => t.window({})), /どれか/);
});
test('実行先の条件に、項目の条件を重ね、動かせない項目は始める前に断る', () => {
  const route = (url) => ({ url, answer: 'abort' }); const config = { name: 'x', app: { dev: { command: 'x', url: 'http://127.0.0.1:1' } }, targets: { web: { kind: 'chrome', app: 'dev', browser: { timezone: 'UTC', colorScheme: 'dark', routes: [route('a')] } }, safari: { kind: 'safari-ios', app: 'dev' }, desk: { kind: 'electron' }, packed: { kind: 'electron', path: 'x.app' }, droid: { kind: 'android-app', path: 'x.apk' } } };
  const to = (target) => destination(config, { target }); const own = browserFor(to('web'), { timezone: 'Asia/Tokyo', routes: [route('b')] });
  assert.deepEqual(own, { timezone: 'Asia/Tokyo', colorScheme: 'dark', routes: [route('b'), route('a')] }); assert.equal(browserFor(to('desk')), undefined);
  const no = (o, ...names) => { for (const n of names) assert.throws(() => assertRunnable([item('1-1', 'x', o, none)], to(n)), (e) => e.name === 'AbortError' && (e.hints[0].includes('skipOn') || (n === 'safari' && process.platform !== 'darwin' && /macOS だけ/.test(e.message))), n); }, ok = (o, ...names) => { for (const n of names) assertRunnable([item('1-1', 'x', o, none)], to(n)); };
  no({ launch: { env: {} } }, 'web', 'safari'); ok({ launch: { env: {} } }, 'desk', 'droid'); no({ browser: {} }, 'safari', 'desk'); ok({ browser: {} }, 'web'); no({ launch: { electronArgs: [] } }, 'packed', 'droid'); no({ launch: { args: [] } }, 'droid');
  no({ instances: { b: {} } }, 'safari', 'droid'); no({ instances: { b: { browser: {} } } }, 'desk'); ok({ instances: { b: {} } }, 'web', 'desk'); ok({ browser: {}, skipOn: ['desk'] }, 'desk');
  const late = [item('1-1', 'x', { browser: {}, attended: true }, none)]; assertRunnable(late, to('desk'), true); assert.throws(() => assertRunnable(late, to('desk')), /browser/);
  assert.throws(() => assertRunnable([], { ...to('desk'), target: { kind: { linux: 'linux-app', win32: 'windows-app' }[process.platform] ?? 'mac-app', path: 'x' } }, true), /headless/); for (const n of ['web', 'droid', ...(process.platform === 'darwin' ? ['safari'] : [])]) assertRunnable([], to(n), true); assert.throws(() => item('1-1', 'x', { instances: { '../x': {} } }, none), /名前/);
  assert.throws(() => checkTargets({ ...config, targets: { a: { kind: 'electron', path: 'x.app', electronArgs: ['-r', 'x'] } } }), /electronArgs/); assert.throws(() => checkTargets({ ...config, targets: { a: { kind: 'electron', isolation: 'x' } } }), /isolation/);
});
test('失敗しても最後まで進み、結果の数・カテゴリごとの時間・失敗の理由を残す。安全の中止では必ず止まる', async (t) => {
  const dir = await tempDir(t); const ui = fakeUi(); const surface = new FakeSurface(); const step = (f) => (c) => c.step('a', 'b', () => f(c));
  const cats = [category('1', 'いち', [item('1-1', 'x', step((c) => c.see('ない'))), item('1-2', 'x', { prepare: () => { throw new Error('用意できない'); } }, step((c) => c.see('押す'))), item('1-3', 'x', { skipOn: ['pc'] }, none)]), category('2', 'に', [item('2-1', 'x', step((c) => c.see('押す')))])];
  const go = async (surface, categories) => { const s = makeSession({ dir, categories, config: { name: 'x', app: { dev: { command: `node -e "require('http').createServer((q,r)=>r.end()).listen(4851,'127.0.0.1')"`, url: 'http://127.0.0.1:4851/' } }, storage: (await import('../../dist/index.js')).browserStorage({ reason: 'x' }), timeout: 100 } }, ui, {}, { createSurface: () => surface }, { keepGoing: true }); try { await s.handle({ type: 'start', selectors: ['all'] }); await s.done(); return s; } finally { await s.close(); } };
  const s = await go(surface, cats); assert.equal(s.state.phase, 'finished', s.state.problem?.message); assert.deepEqual(results(s.state), { '1-1': 'failed', '1-2': 'failed', '1-3': 'skipped', '2-1': 'passed' });
  const out = summarize([...s.reports.values()], cats); assert.match(out, /結果: 成功 1・失敗 2・対象外 1（.*秒）/); assert.match(out, /1 {2}いち: 失敗 2・対象外 1/); assert.match(out, /1-1 {2}「ない」が見えません/); assert.match(out, /1-2 .*用意できない/);
  const bad = await go(new FakeSurface({ isolated: false }), cats); assert.equal(bad.state.phase, 'aborted'); assert.equal(bad.reports.get('1-1').result, 'stopped'); assert.equal(bad.reports.size, 1);
});
test('項目の起動の条件を渡し、一緒に動かすアプリは保存先も画面の場所も分け、確かめ終えるまで何も消さない', async (t) => {
  let s; t.after(() => s?.close()); const dir = await tempDir(t); const ui = fakeUi({ x: 0, y: 0, width: 1000, height: 500 }); const log = [], areas = {}, seen = {}; let bad = false; const folder = (n) => path.join(dir, '.anomalyhunt', 'storage', n);
  const make = (n) => native({ appDir: `/${n}`, launch: async (o) => { areas[n] = o.area; seen[n] = o.env.DIR; log.push(`${n} launch ${o.launch?.args ?? ''}`); }, setArea: async (a) => { areas[n] = a; }, begin: async (start, launch) => { log.push(`${n} begin ${start} ${launch?.args ?? ''}`); }, halt: async () => { log.push(`${n} halt`); }, verifyIsolation: async () => { if (bad && n === '相手') throw Object.assign(new Error('だめ'), { name: 'x' }); }, clearOwnData: async () => { log.push(`${n} clear`); }, close: async () => { log.push(`${n} close`); }, tap: async () => { log.push(`${n} tap`); } });
  let prepared; const one = item('1-1', 'x', { launch: { args: ['自'] }, instances: { 相手: { start: 'b://', launch: { args: ['他'] } } }, prepare: async (c) => { prepared = c; await writeFile(path.join(c.instances.相手.dir, 'p'), '1'); } }, async (c) => { await c.step('a', 'b', async () => { await c.tap('押す'); await c.app('相手').tap('押す'); await c.app('相手').see('押す'); }); });
  const two = item('1-2', 'x', async (c) => { await c.step('a', 'b', () => c.see('押す')); });
  const storage = fileStorage({ env: 'DIR', seenByApp: (c) => c.dir, seed: async (c) => { log.push(`seed ${c.instance ?? '自分'}`); await writeFile(path.join(c.dir, 'seed'), c.appDir); } });
  s = makeSession({ dir, categories: [category('1', 'c', [one, two])], config: { name: 'x', targets: { desk: { kind: 'electron' } }, storage, timeout: 300 } }, ui, {}, { createSurface: (_v, _t, name) => make(name ?? '自分') });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await s.done(); assert.equal(s.state.phase, 'finished', s.state.problem?.message);
  assert.deepEqual(log, ['自分 launch 自', '相手 launch 他', '自分 halt', '相手 halt', '自分 clear', '相手 clear', 'seed 自分', 'seed 相手', '相手 begin b:// 他', '自分 begin / 自', '自分 tap', '相手 tap']);
  assert.deepEqual([areas.自分, areas.相手], [{ x: 0, y: 0, width: 500, height: 500 }, { x: 500, y: 0, width: 500, height: 500 }]); assert.equal(seen.自分, folder('default')); assert.equal(seen.相手, folder('default--相手')); assert.equal(prepared.appDir, '/自分');
  assert.equal(await readFile(path.join(folder('default--相手'), 'seed'), 'utf8'), '/相手'); await access(path.join(folder('default--相手'), 'p')); assert.ok(s.state.current.detail.startsWith('［相手］'));
  log.length = 0; await s.handle({ type: 'start', selectors: ['1-2'] }); await s.done(); assert.equal(log[0], '相手 close', '使わない項目では閉じる'); assert.equal(areas.自分.width, 1000);
  bad = true; log.length = 0; await writeFile(path.join(folder('default'), 'keep'), '1'); await s.handle({ type: 'start', selectors: ['1-1'] }); await s.done(); assert.equal(s.state.phase, 'aborted'); assert.ok(!log.some((l) => /halt|clear|seed/.test(l)), log.join()); await access(path.join(folder('default'), 'keep'));
});
test('appStorage の seed は、アプリの保存場所を空にした後に呼ばれる', async (t) => {
  let s; t.after(() => s?.close()); const dir = await tempDir(t); const app = native({ appDir: '/x' }); const storage = appStorage({ reason: 'x', seed: (c) => { app.log.push(`seed ${c.appDir}`); } });
  s = makeSession({ dir, categories: [category('1', 'c', [item('1-1', 'x', (c) => c.step('a', 'b', () => c.see('押す')))])], config: { name: 'x', targets: { desk: { kind: 'electron', build: 'exit 1' } }, storage } }, fakeUi(), {}, { createSurface: () => app }, { noBuild: true });
  await s.handle({ type: 'start', selectors: ['all'] }); await s.done(); assert.equal(s.state.phase, 'finished', s.state.problem?.message); /* noBuild なら、失敗するビルドも動かさない */ const i = app.log.indexOf('seed /x'); assert.equal(app.log[i - 1], 'clear'); assert.match(app.log[i + 1], /^begin/);
});
test('ページを開く前に動かす関数は、短い書き方でも動く形にし、動かせないものは断る', () => {
  const o = { init() { return 1; }, async wait() { return 2; }, arrow: () => 3, old: function () { return 4; } };
  for (const f of Object.values(o)) assert.equal(typeof new Function(`return (${sourceOf(f)})`)(), 'function'); assert.equal(new Function(`return (${sourceOf(o.init)})()`)(), 1);
  assert.throws(() => sourceOf(o.init.bind(null)), { name: 'AbortError' });
});
test('起動して分かった名前の場所も、その時の状態と比べて見張る', async (t) => {
  const dir = await tempDir(t), [key, ...at0] = { darwin: ['HOME', 'Library', 'Application Support'], win32: ['APPDATA'] }[process.platform] ?? ['XDG_DATA_HOME'], was = process.env[key]; process.env[key] = dir; t.after(() => { if (was === undefined) delete process.env[key]; else process.env[key] = was; });
  const at = (n) => path.join(dir, ...at0, n); for (const n of ['あ', 'い']) { await mkdir(at(n), { recursive: true }); await writeFile(path.join(at(n), 'db'), '1'); }
  const u = new UsualData(['あ']); await u.remember(); await writeFile(path.join(at('い'), 'db'), '起動の前'); await u.add(['あ', 'い']); assert.equal(await u.touched(), undefined);
  await writeFile(path.join(at('い'), 'db'), '書き換え!!'); assert.equal(await u.touched(), path.join(at('い'), 'db'));
});
test('launch.env に undefined を書いたものは、ターミナルから受け継いだ分も渡さない', () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'mac', '/x'); s.options = { env: { A: '1' } }; s.launchOptions = { env: { B: undefined, C: '3' } };
  assert.deepEqual(s.envFor({ A: '2' }, { B: 'シェル', D: '4' }), { A: '2', C: '3', D: '4', ANOMALYHUNT: '1' });
});
test('端末のウィンドウの、1ピクセルの揺れは、大きさが変わったとみなさない', async () => {
  const { sameSize } = await import('../../dist/platform/device-window.js'); const a = { width: 490, height: 1049 };
  assert.equal(sameSize(a, { width: 491, height: 1049 }), true); assert.equal(sameSize({ width: 491, height: 1048 }, a), true); assert.equal(sameSize(a, { width: 492, height: 1049 }), false); assert.equal(sameSize(a, { width: 490, height: 1040 }), false);
});
test('iOS の Safari のセッションは、終わったと確かめてから、次を始める', async (t) => {
  const { createServer } = await import('node:http'); const { IosSimulatorSurface } = await import('../../dist/surfaces/ios-simulator.js');
  // 答え方：'ok'・'hang'（答えない）・エラーの名前
  const play = async (how, quit = async () => {}, dies = 'SIGTERM') => {
    const log = []; const server = createServer((q, r) => { const key = `${q.method} ${q.url.replace('/session/old', '')}`, a = [how[key] ?? 'ok'].flat(), now = a.length > 1 ? how[key].shift() : a[0]; log.push(key); if (now === 'hang') { q.socket.on('close', () => log.push(`中断 ${key}`)); return; } r.writeHead(now === 'ok' ? 200 : 500, { 'content-type': 'application/json' }); r.end(JSON.stringify({ value: now === 'ok' ? { sessionId: 'new' } : { error: now, message: '' } })); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); server.closeAllConnections(); });
    const s = new IosSimulatorSurface(); Object.assign(s, { base: `http://127.0.0.1:${server.address().port}`, session: 'old', device: { udid: 'x' }, driver: { pid: 99, exitCode: null, signalCode: null, kill(x = 'SIGTERM') { log.push(x === 'SIGTERM' ? 'ドライバーを止める' : 'ドライバーを強く止める'); if (x === dies) setTimeout(() => { this.signalCode = x; log.push('ドライバーが終わった'); }, 120); return true; } } });
    s.startDriver = async () => { log.push('ドライバーを始める'); s.driver = { exitCode: 0, signalCode: null, kill() {} }; }; const real = s.quitSafari; s.quitSafari = async () => { log.push('Safari を終わらせる'); s.stale = true; await quit(); s.stale = false; }; assert.equal(typeof real, 'function');
    const at = Date.now(), error = await s.clearOwnData().then(() => undefined, (e) => e); return { log, error, ms: Date.now() - at, s };
  };
  const gone = { 'POST /url': 'invalid session id', 'DELETE ': 'invalid session id' };
  const [hard, immortal, plain, asked, stuck, dismiss, dead, refused] = await Promise.all([play(gone, undefined, 'SIGKILL'), play(gone, undefined, 'なし'), play({}), play({ 'POST /url': ['unexpected alert open', 'ok'] }), play({ 'DELETE ': 'hang' }), play({ 'POST /url': 'unexpected alert open', 'POST /alert/dismiss': 'hang' }), play({ 'POST /url': 'invalid session id', 'DELETE ': 'invalid session id' }), play({ 'POST /url': ['unexpected alert open', 'ok'] }, async () => { throw new Error('終わらない'); })]);
  assert.deepEqual(plain.log, ['POST /url', 'DELETE ', 'POST /session']);
  assert.deepEqual(asked.log, ['POST /url', 'POST /alert/dismiss', 'POST /url', 'DELETE ', 'Safari を終わらせる', 'POST /session']);
  assert.deepEqual(stuck.log.filter((x) => !x.startsWith('中断')), ['POST /url', 'DELETE ', 'ドライバーを止める', 'ドライバーが終わった', 'Safari を終わらせる', 'ドライバーを始める', 'POST /session']); assert.ok(stuck.log.includes('中断 DELETE ')); assert.ok(stuck.ms < 8000, String(stuck.ms));
  assert.deepEqual(dismiss.log.filter((x) => !x.startsWith('中断')), ['POST /url', 'POST /alert/dismiss', 'DELETE ', 'Safari を終わらせる', 'POST /session']); assert.ok(dismiss.ms < 8000, String(dismiss.ms));
  assert.deepEqual(dead.log, ['POST /url', 'DELETE ', 'ドライバーを止める', 'ドライバーが終わった', 'Safari を終わらせる', 'ドライバーを始める', 'POST /session']);
  assert.deepEqual(hard.log.slice(2), ['ドライバーを止める', 'ドライバーを強く止める', 'ドライバーが終わった', 'Safari を終わらせる', 'ドライバーを始める', 'POST /session']);
  assert.match(immortal.error.message, /safaridriver を終わらせられない/); assert.match(immortal.error.hints[0], /kill -9 99/); assert.deepEqual(immortal.log.slice(2), ['ドライバーを止める', 'ドライバーを強く止める']); assert.ok(immortal.s.driver); assert.equal(immortal.s.stale, true);
  assert.match(refused.error.message, /終わらない/); assert.ok(!refused.log.includes('POST /session')); assert.equal(refused.s.stale, true);
});
