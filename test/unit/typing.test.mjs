import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ElectronSurface, loaded, watchMenu } from '../../dist/surfaces/electron.js';
import { mayClose, PlaywrightSurface } from '../../dist/surfaces/playwright-surface.js';
import { Gate, MAX_SPEED } from '../../dist/core/gate.js';
import { drive, FakeSurface } from '../helper.mjs';

/** 押したあとに、欄を見失う画面 */
const losing = (cursor, before = { value: '' }) => { const s = new FakeSurface({ focused: async () => cursor }); s.elements = { 欄: before, 別: { value: '' } }; s.onTap = () => { s.elements = { 別: { value: '' } }; }; s.clearFocused = async () => {}; s.type = async () => {}; return s; };
const filled = async (s, options) => { const d = drive(s); await d.step(() => d.t.fill('欄', 'さくら', options)); return { text: d.ops.at(-1), hidden: d.secretTexts.has('さくら') }; };
test('押したあとに欄を見失っても、カーソルが普通の欄にあれば伏せない。確かめられなければ伏せる', async () => {
  assert.deepEqual(await filled(losing({ secret: false })), { text: '「欄」に「さくら」と入力する', hidden: false });
  assert.equal((await filled(losing(null))).hidden, true); assert.equal((await filled(losing({ secret: true }))).hidden, true); assert.equal((await filled(losing({ secret: false }, { value: '', secret: true }))).hidden, true);
});
test('伏せる値でないと書いても、パスワード欄では伏せる', async () => {
  const no = { secret: false }; assert.equal((await filled(losing(null), no)).hidden, false); assert.equal((await filled(losing({ secret: true }), no)).hidden, true); assert.equal((await filled(losing(null, { secret: true }), no)).hidden, true);
  const typed = async (s, tap) => { const d = drive(s); await d.step(async () => { if (tap) await d.t.tap('欄'); await d.t.type('さくら', no); }); return d.secretTexts.has('さくら'); };
  assert.equal(await typed(new FakeSurface()), false); assert.equal(await typed(new FakeSurface({ focused: async () => ({ secret: true }) })), true); assert.equal(await typed(new FakeSurface({ elements: { 欄: { secret: true } } }), true), true, 'カーソルを確かめられなくても、押したのがパスワード欄なら伏せる');
  const moved = drive(new FakeSurface({ key: async () => {} })); await moved.step(async () => { await moved.t.tap('欄'); await moved.t.key('Tab'); await moved.t.type('さくら', no); }); assert.equal(moved.secretTexts.has('さくら'), true, 'Tab で移った先が分からなければ伏せる');
});
test('メニューで選んだことが、アプリに届いたかを見分ける', async () => {
  const clicked = []; const make = () => { const items = [{ label: 'x' }, { label: '編集', submenu: { items: [{ label: '&数える…', click: (...a) => { clicked.push(a); } }, { label: '拡大', role: 'zoomin', click() {} }] } }]; return { items }; };
  let menu = make(); const put = (m) => { menu = m; }, Menu = { getApplicationMenu: () => menu, setApplicationMenu: put }; const count = () => menu.items[1].submenu.items[0]; const state = () => globalThis.anomalyhuntMenu;
  const was = count().click; assert.equal(watchMenu({ Menu }, ['編集', '数える']), true); count().click('a', 'b'); assert.equal(await state().heard, true); assert.deepEqual(clicked, [['a', 'b']]); assert.equal(count().click, was, '元に戻す'); assert.equal(Menu.setApplicationMenu, put); assert.equal(state().off(), true, '届いた');
  watchMenu({ Menu }, ['編集', '数える']); assert.equal(state().off(), false, '選ばれていない'); assert.equal(await state().heard, false); assert.equal(count().click, was); assert.equal(Menu.setApplicationMenu, put);
  for (const which of ['前', '後']) {
    clicked.length = 0; watchMenu({ Menu }, ['編集', '数える']); const old = count(), next = make(); Menu.setApplicationMenu(next); assert.equal(menu, next); (which === '前' ? old : count()).click(which);
    assert.equal(await state().heard, true, `作り直したときに、${which}の項目が選ばれても分かる`); assert.deepEqual(clicked, [[which]]); assert.equal(Menu.setApplicationMenu, put); assert.equal(old.click.name, 'click'); assert.equal(count().click.name, 'click');
  }
  for (const click of [true, false]) {
    clicked.length = 0; const plain = count().click; watchMenu({ Menu }, ['編集', '数える']); Menu.setApplicationMenu(menu); Menu.setApplicationMenu(menu); if (click) count().click('同じ');
    assert.equal(state().off(), click); assert.equal(clicked.length, click ? 1 : 0); assert.equal(count().click, plain, '同じメニューを設定し直しても、元に戻す'); assert.equal(Menu.setApplicationMenu, put);
  }
  for (const click of [true, false]) for (const again of [true, false]) {
    clicked.length = 0; const newer = (...a) => { clicked.push(['新しい', ...a]); }; watchMenu({ Menu }, ['編集', '数える']); count().click = newer; if (again) Menu.setApplicationMenu(menu); if (click) count().click('x');
    assert.equal(state().off(), click, '見張る間に処理を差し替えても分かる'); assert.deepEqual(clicked, click ? [['新しい', 'x']] : []); assert.deepEqual(Object.getOwnPropertyDescriptor(count(), 'click'), { value: newer, writable: true, enumerable: true, configurable: true });
  }
  for (const click of [true, false]) {
    menu = make(); clicked.length = 0; watchMenu({ Menu }, ['編集', '数える']);
    for (const name of ['内', '外']) { const before = count().click; count().click = (...a) => { clicked.push(name); return before(...a); }; } if (click) count().click('x');
    assert.equal(state().off(), click); if (!click) count().click('x'); assert.deepEqual(clicked, ['外', '内', ['x']], '今の処理を包み直しても、1回ずつ動く'); clicked.length = 0; count().click('y'); assert.deepEqual(clicked, ['外', '内', ['y']], 'やめた後も動く');
    menu = make(); const same = count().click; watchMenu({ Menu }, ['編集', '数える']); count().click = count().click; if (click) count().click(); state().off(); assert.equal(count().click, same, '取り出して、そのまま戻しても、元の処理が残る');
  }
  watchMenu({ Menu }, ['編集', '数える']); Menu.setApplicationMenu(make()); assert.equal(state().off(), false, '作り直した後も、選ばれなければ、届いていない');
  assert.equal(watchMenu({ Menu }, ['編集', '拡大']), false, 'OS が処理するものは見張れない'); assert.equal(watchMenu({ Menu }, ['編集', 'ない']), false); menu = null; assert.equal(watchMenu({ Menu }, ['編集', '数える']), false); delete globalThis.anomalyhuntMenu;
});
test('メニューで選んだことが届かないときも、届いたかを確かめられないときも、理由を示して失敗にする', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  /** answer は、見張りをやめるときの、アプリの答え。何も書かなければ、答えない */
  const menu = async (answer, click) => {
    const never = new Promise(() => {}), items = [{ label: '編集', submenu: { items: [{ label: '数える', click() {} }] } }], Menu = { getApplicationMenu: () => ({ items }), setApplicationMenu() {} };
    const app = { evaluate: async (f, arg) => { if (f === watchMenu) return f({ Menu }, arg); return /off/.test(String(f)) ? answer ?? never : f(); } };
    const s = Object.assign(new ElectronSurface({}, 'x', '.'), { app, proc: { exitCode: null, signalCode: null }, options: {}, helper: { menu: async () => { if (click) items[0].submenu.items[0].click(); } }, dialogs: async () => [], hasMenuBar: async () => true });
    let over = false; const r = s.menu(['編集', '数える']).then(() => '届いた', (e) => e.message).finally(() => { over = true; });
    for (let i = 0; i < 1000 && !over; i++) { t.mock.timers.tick(50); await new Promise((x) => setImmediate(x)); } return r;
  };
  assert.equal(await menu(undefined, true), '届いた'); assert.match(await menu(false), /届きませんでした/); assert.equal(await menu(true), '届いた', '重い処理の後に答えた'); assert.match(await menu(), /確かめられません（アプリが答えません）/); delete globalThis.anomalyhuntMenu;
});
test('別のアプリの t.check の間は、記録に残す画面も、そのアプリにする', async () => {
  const other = new FakeSurface(), d = drive(new FakeSurface(), { instances: { 相手: { surface: other, url: '' } } });
  await d.step(async () => { await d.t.tap('押す'); await d.t.app('相手').check('よい', () => d.active() === other); assert.equal(d.active(), other); await d.t.check('よい', () => true); assert.equal(d.active(), other, 't.check では変えない'); });
});
test('読み終わった知らせが来なくても、ページに尋ねて先へ進む。読み終わらなければ、待ち続ける', async () => {
  const page = (o) => ({ waitForLoadState: () => new Promise(() => {}), evaluate: async () => true, isClosed: () => false, ...o }), late = (ms) => new Promise((_, no) => setTimeout(() => no(new Error('時間切れ')), ms));
  await loaded(page()); await loaded(page({ waitForLoadState: async () => {}, evaluate: () => assert.fail('尋ねない') }));
  await assert.rejects(loaded(page({ evaluate: async () => false, waitForLoadState: () => late(1800) })), /時間切れ/); await loaded(page({ isClosed: () => true, waitForLoadState: () => late(10) }));
});
test('長い間隔で打つ間に止めても、間隔が過ぎるのを待たずに、文字を入れる道具を元に戻す', async () => {
  for (const how of ['停止', '項目の終わり']) {
    const log = [], gate = new Gate(); gate.setSpeed(MAX_SPEED); const d = drive(new FakeSurface({ insert: async (c) => { log.push(c); }, insertEnd: async () => { log.push('戻す'); } }), { gate }), from = Date.now();
    const typing = d.step(() => d.t.type('あい', { interval: 60_000 })).catch((e) => e.name); await new Promise((r) => setTimeout(r, 100)); assert.deepEqual(log, ['あ']);
    if (how === '停止') gate.stop(); else assert.equal(await d.end(), true); assert.equal(await typing, 'StopError', how); assert.deepEqual(log, ['あ', '戻す'], how); assert.ok(Date.now() - from < 2000);
  }
});

test('送った操作でウィンドウが閉じて、返事だけが届かないときは、失敗にしない', async () => {
  const gone = () => Promise.reject(new Error('mouse.up: Target page, context or browser has been closed')); let closed = false; const page = { isClosed: () => closed };
  await mayClose(page, () => { closed = true; return gone(); }); await assert.rejects(mayClose(page, gone), /has been closed/, '送る前から閉じていた');
  closed = false; await assert.rejects(mayClose(page, gone), /has been closed/, '閉じていない'); await assert.rejects(mayClose(page, async () => { closed = true; throw new Error('ほかの失敗'); }), /ほかの失敗/);
});

test('押した瞬間に閉じるウィンドウも、離した後に閉じるウィンドウも、押せたとみなす。動かす前から閉じていたら、失敗にする', async () => {
  const tap = async (when, how = 'tap') => {
    let closed = when === 'move'; const step = (name) => async () => { if (when === name) closed = true; if (closed) throw new Error(`mouse.${name}: Target page, context or browser has been closed`); if (when === `${name} の後`) closed = true; };
    const page = { isClosed: () => closed, mouse: { move: step('move'), down: step('down'), up: step('up') } }; await PlaywrightSurface.prototype[how].call({ guard() {}, page: async () => page }, { x: 1, y: 1 }, how === 'longPress' ? 0.01 : undefined); return closed;
  };
  for (const how of ['tap', 'doubleTap', 'longPress']) for (const when of ['down', 'down の後', 'up', 'up の後']) assert.equal(await tap(when, how), true, `${how} ${when}`);
  for (const how of ['tap', 'doubleTap', 'longPress']) { await assert.rejects(tap('move', how), /has been closed/); assert.equal(await tap('', how), false); }
});
