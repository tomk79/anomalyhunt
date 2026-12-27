import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webRoles } from '../../dist/surfaces/ios-web.js';
import { findInTree, nest, openArea, showsInTree, textOf } from '../../dist/surfaces/tree.js';

let y = 0;
const n = (role, name, extra = {}, ...children) => ({ role, name, id: '', rect: [10, (y += 40), 100, 20], enabled: true, ...extra, children });
const root = (...children) => ({ role: 'window', name: '', id: '', rect: [0, 0, 400, 2000], enabled: true, children });
const names = (roots, t) => findInTree(roots, t).map((f) => textOf(f.node));

test('役割・名前・文字・ラベル・testId で、部品を1つに決められる', () => {
  y = 0; const r = [root(n('heading', 'メモ帳'), n('textbox', '', { label: 'メモの内容', value: '牛乳' }), n('list', '', {}, n('listitem', '', {}, n('text', '本を返す'), n('button', '削除')), n('listitem', '', {}, n('text', '電球を買う'), n('button', '削除', { id: 'del' }))))];
  assert.equal(findInTree(r, { role: 'button', name: '削除' }).length, 2);
  assert.equal(findInTree(r, { role: 'button', name: '削除', within: { role: 'listitem', text: '電球' } })[0].node.id, 'del');
  assert.equal(findInTree(r, { label: 'メモの内容' })[0].value, '牛乳'); assert.equal(findInTree(r, { testId: 'del' }).length, 1); assert.deepEqual(names(r, { any: 'メモ帳' }), ['メモ帳']);
  assert.equal(findInTree(r, { role: 'listitem', nth: 1 })[0].node, r[0].children[2].children[1]); assert.throws(() => findInTree(r, { css: '.x' }), /ウェブの画面だけ/);
});
test('親が子の名前を繰り返しても、1つに数える', () => {
  y = 0; const r = [root(n('button', '保存', {}, n('', '保存', {}, n('text', '保存'))), n('button', '', {}, n('text', '送る')))];
  assert.equal(findInTree(r, { role: 'button', name: '保存' }).length, 1); assert.equal(findInTree(r, { any: '保存' })[0].node.role, 'button'); assert.equal(findInTree(r, { text: '保存' }).length, 1); assert.equal(findInTree(r, { any: '送る' })[0].node.role, 'button');
});
test('ダイアログが開いている間は、その外を押せない', () => {
  y = 0; const r = [root(n('button', '追加')), { ...n('dialog', '確認', {}, n('button', 'やめる')), rect: [50, 50, 200, 100] }];
  assert.match(findInTree(r, { any: '追加' })[0].coveredBy, /ダイアログ/); assert.equal(findInTree(r, { any: 'やめる' })[0].coveredBy, undefined);
});
test('文字入力のキーボードの中は探さず、隠れたものを知らせる', () => {
  y = 0; const r = [root({ ...n('button', '送信'), rect: [10, 1700, 100, 20] }, { ...n('keyboard', '', {}, n('button', '送信')), rect: [0, 1600, 400, 400] })];
  const f = findInTree(r, { role: 'button', name: '送信' }); assert.equal(f.length, 1); assert.equal(f[0].coveredBy, '文字入力のキーボード');
});
test('OS ごとの値の違いをそろえ、空の欄と切り替えの本体を見分ける', () => {
  y = 0; const inner = { ...n('switch', '', { value: '1' }), rect: [300, 40, 50, 20] };
  const r = [root({ ...n('switch', '知らせる', { value: '1' }, inner), rect: [0, 40, 400, 20] }, n('textbox', '', { placeholder: '名前', value: '名前' }), n('textbox', '暗証', { secret: true, value: '1234' }))];
  const s = findInTree(r, { role: 'checkbox', name: '知らせる' }); assert.equal(s.length, 1); assert.equal(s[0].value, 'true'); assert.equal(s[0].rect.x, 300);
  assert.equal(findInTree(r, { label: '名前' })[0].value, ''); const p = findInTree(r, { label: '暗証' })[0]; assert.equal(p.value, undefined); assert.equal(p.secret, true);
});
test('画面の外と、大きさのないものを見分ける', () => {
  const r = [{ ...root({ ...n('text', '下のほう'), rect: [0, 1500, 100, 20] }, { ...n('text', '見えない'), rect: [0, 0, 0, 0] }), rect: [0, 0, 400, 800] }];
  assert.equal(findInTree(r, { text: '下のほう' })[0].inView, false); assert.equal(findInTree(r, { text: '見えない' }).length, 0);
});
test('画面より大きいものは真ん中が見えていればよく、キーボードの分は画面から除く', () => {
  const long = (top) => [{ ...root({ ...n('text', '長い文'), rect: [0, top, 100, 1500] }), rect: [0, 0, 400, 800] }];
  assert.equal(findInTree(long(-300), { text: '長い文' })[0].inView, true); assert.equal(findInTree(long(100), { text: '長い文' })[0].inView, false);
  assert.deepEqual(openArea([{ ...root({ ...n('keyboard', ''), rect: [0, 500, 400, 300] }), rect: [0, 0, 400, 800] }]), [0, 0, 400, 500]);
});
test('伏せる値が見えていれば、表記が違っても気づく', () => {
  y = 0; const r = [root(n('text', '番号: 1,234'), n('textbox', '欄', { value: 'ab' }), n('textbox', '暗証', { secret: true, value: 'xyz' }))];
  assert.equal(showsInTree(r, ['1234']), true); assert.equal(showsInTree(r, ['abcd']), true, '入力の途中'); assert.equal(showsInTree(r, ['xyz']), false, '伏せて表示される欄'); assert.equal(showsInTree(r, ['9999']), false);
});
test('iOS の WebView の中で、役割の伝わらない部品を見分ける', () => {
  y = 0; const t = (name) => n('text', name, { value: name }); const o = (name, value, ...c) => n('', name, { value }, ...c);
  const web = o('', '', o('メモ帳', '1', t('メモ帳')), o('', '', o('甲', '', t('甲'), n('button', '消す')), o('丁', '', o('1', ''), t('丁'))), o('枠', '', t('戊')), o('案内, ナビゲーション', '', t('先頭')), o('円', '0'), t('円'), o('進み', '3.00'), o('色', '青'), o('確認, Webダイアログ', '', n('button', 'はい')));
  const r = [webRoles(root(o('外', '', t('外')), n('webview', '', {}, web, o('Vertical scroll bar', '0%'))))];
  assert.deepEqual(web.children.map((c) => c.role), ['heading', 'list', '', 'navigation', 'radio', 'text', 'progressbar', 'combobox', 'dialog']); assert.deepEqual(web.children[1].children.map((c) => c.role), ['listitem', 'listitem']);
  assert.equal(web.children.at(-1).name, '確認'); assert.equal(r[0].children[0].role, ''); assert.equal(r[0].children[1].children[1].role, '');
  assert.equal(findInTree(r, { role: 'button', name: '消す', within: { role: 'listitem', text: '甲' } }).length, 1); assert.equal(findInTree(r, { label: '色' })[0].value, '青');
});
test('React Native が平らにした入れ物を、位置から元の親子に戻す', () => {
  const at = (node, y, h = 20) => ({ ...node, rect: [0, y, 100, h] }); y = 0;
  const r = [nest(root(at(n('', '', { id: 'row-1' }), 100, 40), at(n('text', '本を返す'), 105), at(n('button', '削除'), 105), at(n('', '', { id: 'row-2' }), 140, 40), at(n('text', '電球を買う'), 145), at(n('button', '削除', { id: 'b2' }), 145), at(n('text', '2 件'), 200)))];
  assert.equal(findInTree(r, { role: 'button', name: '削除', within: { testId: 'row-2' } })[0].node.id, 'b2'); assert.equal(findInTree(r, { testId: 'row-1', text: '本を返す' }).length, 1);
  assert.equal(findInTree(r, { text: '2 件', within: { testId: 'row-2' } }).length, 0); assert.equal(findInTree(r, { role: 'button', name: '削除' }).length, 2);
});
