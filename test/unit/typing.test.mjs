import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchMenu } from '../../dist/surfaces/electron.js';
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
  let menu = make(); const Menu = { getApplicationMenu: () => menu }; const count = () => menu.items[1].submenu.items[0]; const state = () => globalThis.anomalyhuntMenu;
  const was = count().click; assert.equal(watchMenu({ Menu }, ['編集', '数える']), true); count().click('a', 'b'); assert.equal(await state().heard, true); assert.deepEqual(clicked, [['a', 'b']]); assert.equal(count().click, was, '元に戻す'); assert.equal(state().off(), false);
  watchMenu({ Menu }, ['編集', '数える']); assert.equal(state().off(), true, '選ばれていない'); assert.equal(await state().heard, false); assert.equal(count().click, was);
  watchMenu({ Menu }, ['編集', '数える']); menu = make(); assert.equal(state().off(), false, 'メニューを作り直したら、届かなかったとは言えない');
  assert.equal(watchMenu({ Menu }, ['編集', '拡大']), false, 'OS が処理するものは見張れない'); assert.equal(watchMenu({ Menu }, ['編集', 'ない']), false); menu = null; assert.equal(watchMenu({ Menu }, ['編集', '数える']), false); delete globalThis.anomalyhuntMenu;
});
