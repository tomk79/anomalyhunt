import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MacAppSurface } from '../../dist/surfaces/mac-app.js';
import { AndroidAppSurface } from '../../dist/surfaces/android-app.js';
import { IosAppSurface, placeRemote } from '../../dist/surfaces/ios-app.js';
import { webRoles } from '../../dist/surfaces/ios-web.js';
import { clearStart, findInTree, nest, openArea, showsInTree, textOf } from '../../dist/surfaces/tree.js';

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
  const r = [root({ ...n('switch', '知らせる', { value: '1' }, inner), rect: [0, 40, 400, 20] }, n('textbox', '', { placeholder: '名前', value: '' }), n('textbox', '', { placeholder: '町', value: '町' }), n('textbox', '暗証', { secret: true, value: '1234' }))];
  const s = findInTree(r, { role: 'checkbox', name: '知らせる' }); assert.equal(s.length, 1); assert.equal(s[0].value, 'true'); assert.equal(s[0].rect.x, 300);
  assert.equal(findInTree(r, { label: '名前' })[0].value, ''); assert.equal(findInTree(r, { label: '町' })[0].value, '町'); const p = findInTree(r, { label: '暗証' })[0]; assert.equal(p.value, undefined); assert.equal(p.secret, true);
});
test('画面の外と、大きさのないものを見分ける', () => {
  const r = [{ ...root({ ...n('text', '下のほう'), rect: [0, 1500, 100, 20] }, { ...n('text', '見えない'), rect: [0, 0, 0, 0] }), rect: [0, 0, 400, 800] }];
  assert.equal(findInTree(r, { text: '下のほう' })[0].inView, false); assert.equal(findInTree(r, { text: '見えない' }).length, 0);
});
test('画面より大きいものは真ん中が見えていればよく、キーボードの分は画面から除く', () => {
  const long = (top) => [{ ...root({ ...n('text', '長い文'), rect: [0, top, 100, 1500] }), rect: [0, 0, 400, 800] }];
  assert.equal(findInTree(long(-300), { text: '長い文' })[0].inView, true); assert.equal(findInTree(long(100), { text: '長い文' })[0].inView, false);
  // 中心（押す位置）が見えているか
  assert.deepEqual([-300, 100, -900].map((top) => findInTree(long(top), { text: '長い文' })[0].offscreen), [false, true, true]);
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
test('キーボードが出ている間は、候補に伏せる値が写りうるので、見えているとみなす', () => {
  assert.equal(showsInTree([root(n('textbox', '', { value: '' }))], ['ひみつの言葉']), false);
  assert.equal(showsInTree([root(n('textbox', '', { value: '' })), { ...n('keyboard', ''), rect: [0, 500, 400, 300] }], ['ひみつの言葉']), true);
});
test('複数行の入力欄の上からは、画面を送り始めない', () => {
  const area = [0, 0, 400, 800], at = (rect, travel = -400) => { const p = clearStart([{ ...root({ ...n('textbox', '長い文'), rect }), rect: area }], area, travel); return [p.x, Math.round(p.y)]; };
  assert.deepEqual(at([20, 100, 360, 90]), [200, 600]); assert.deepEqual(at([20, 560, 360, 90]), [8, 600]); assert.deepEqual(at([150, 560, 240, 90]), [100, 600]); assert.deepEqual(at([20, 590, 360, 20]), [200, 600]);
  // 横幅いっぱいなら、上下にずらす。どこにも空きがなければ、真ん中から送る
  assert.deepEqual(at([0, 450, 400, 250]), [200, 720]); assert.deepEqual(at([0, 100, 400, 250], 400), [200, 80]); assert.deepEqual(at([0, 0, 400, 800]), [200, 600]);
});
test('macOS のホイールも、複数行の入力欄を避けた場所へ送る', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); const sent = []; let down = 900;
  s.tree = async () => [{ ...root({ ...n('textbox', '長い文'), rect: [0, 450, 400, 250] }, { ...n('button', '送信'), rect: [10, down, 100, 20] }), rect: [0, 0, 400, 800] }];
  s.ask = async (op, a) => { sent.push([op, a.x, a.y]); if (a.y < 450 || a.y > 700) down += a.dy; };
  await s.reveal({ role: 'button', name: '送信' }); assert.ok(sent.length); for (const [op, , y] of sent) assert.ok(op === 'scroll' && (y < 450 || y > 700), `${op} ${y}`); assert.ok(down <= 780);
});
test('横に送れる一覧の、部品として現れていないものも探し、なければ元に戻す', async () => {
  const make = () => { const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); const st = { at: 0 };
    s.tree = async () => [{ ...root({ ...n('', '', { sideways: true }, ...[0, 1, 2].map((i) => ({ ...n('button', `札 ${st.at + i}`), rect: [i * 100, 300, 90, 20] }))), rect: [0, 300, 400, 20] }), rect: [0, 0, 400, 800] }];
    s.scroll = async (a, b) => { if (a.y === b.y) st.at = Math.max(0, Math.min(17, st.at + (a.x > b.x ? 2 : -2))); }; return { s, st }; };
  const a = make(); await a.s.seek({ role: 'button', name: '札 15' }); assert.equal((await a.s.find({ role: 'button', name: '札 15' })).length, 1);
  const b = make(); await b.s.seek({ role: 'button', name: 'ない札' }); assert.equal(b.st.at, 0);
});
test('隠れている対象は、その対象がある列や行から送る', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); const sent = []; let left = 900, top = 300;
  s.tree = async () => [{ ...root({ ...n('button', '送信'), rect: [left, top, 40, 20] }), rect: [0, 0, 400, 800] }]; s.ask = async (_op, a) => { sent.push(a); left += a.dx; top += a.dy; };
  await s.reveal({ role: 'button', name: '送信' }); assert.ok(left >= 0 && left <= 360); assert.ok(sent.every((a) => a.y === 310 && a.dy === 0));
  sent.length = 0; left = 30; top = 1500; await s.reveal({ role: 'button', name: '送信' }); assert.ok(top >= 0 && top <= 780); assert.ok(sent.every((a) => a.x === 50));
});
test('スクロールの区画で切り取られているものは、画面の中にあっても、見えていないとみなす', async () => {
  let left = 500, top = 700; const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); const sent = [];
  s.tree = async () => [{ ...root({ ...n('', '', { clips: true }, { ...n('button', '札'), rect: [left, top, 60, 20] }), rect: [0, top - 10, 400, 40] }), rect: [0, 0, 800, 600] }];
  s.ask = async (op, a) => { if (op === 'shown') return false; assert.equal(op, 'scroll'); sent.push(a); if (a.dy) top += a.dy; else if (a.y > top - 10 && a.y < top + 30 && a.x < 400) left += a.dx; };
  assert.equal((await s.find({ role: 'button', name: '札' }))[0].inView, false); await s.reveal({ role: 'button', name: '札' });
  assert.ok(left >= 0 && left <= 340 && top <= 580, `${left} ${top}`); assert.equal((await s.find({ role: 'button', name: '札' }))[0].inView, true);
  assert.ok(sent[0].dy && sent.at(-1).dx, '区画を画面に入れてから、区画の中を送る');
});
test('ウェブの画面で親からはみ出したものは、本当に映っているかを、道順で尋ねて決める', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let shown; const asked = [];
  s.tree = async () => [{ ...root({ ...n('webview', '', { path: [0, 0] }, { ...n('', '', { path: [0, 0, 2] }), rect: [0, 0, 400, 40], children: [{ ...n('button', '札', { path: [0, 0, 2, 7] }), rect: [500, 10, 60, 20] }] }), rect: [0, 0, 800, 600] }), rect: [0, 0, 800, 600] }];
  s.ask = async (op, a) => { asked.push([op, a]); return shown; }; const seen = async () => (await s.find({ role: 'button', name: '札' }))[0].inView;
  shown = true; assert.equal(await seen(), true); shown = false; assert.equal(await seen(), false); assert.equal((await s.find({ role: 'button', name: '札' }))[0].offscreen, true); assert.deepEqual(asked[0], ['shown', { x: 530, y: 20, path: [0, 0, 2, 7], above: 3 }]);
});
test('ウィンドウに収まらない部品も、中心が親からはみ出していれば、映っているかを尋ねる', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let shown = false; s.ask = async () => shown;
  s.tree = async () => [{ ...root({ ...n('webview', '', { path: [0, 0] }, { ...n('', '', { path: [0, 0, 2] }), rect: [0, 0, 400, 40], children: [{ ...n('button', '札', { path: [0, 0, 2, 7] }), rect: [350, 10, 600, 20] }] }), rect: [0, 0, 800, 600] }), rect: [0, 0, 800, 600] }];
  const get = async () => (await s.find({ role: 'button', name: '札' }))[0]; const hidden = await get(); assert.equal(hidden.offscreen, true); assert.deepEqual(hidden.clips.at(-1), [0, 0, 400, 40]); shown = true; assert.equal((await get()).offscreen, false);
});
test('ウィンドウの外に出たメニューは、映っていれば押せるとみなす', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let shown = true; s.ask = async () => shown;
  s.tree = async () => [{ ...root({ ...n('menuitem', '複製'), rect: [500, 10, 60, 20] }), rect: [0, 0, 400, 300] }]; const off = async () => (await s.find({ role: 'menuitem', name: '複製' }))[0].offscreen;
  assert.equal(await off(), false); shown = false; assert.equal(await off(), true);
});
test('内側の区画が末尾まで送ってあれば、外側を送る', async () => {
  // 画面は 400×800。大きさが同じくらいの区画と、画面より大きい（左右に余白のある）区画の両方で
  for (const [h, x] of [[600, 0], [1000, 20]]) {
    const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let top = 350;
    s.tree = async () => [{ ...root({ ...n('', '', { clips: true }, { ...n('button', '末尾'), rect: [30, top + h - 30, 100, 20] }), rect: [x, top, 400 - x * 2, h] }), rect: [0, 0, 400, 800] }];
    s.ask = async (op, a) => { if (a.y < top || a.y > top + h || a.x < x || a.x > 400 - x) top += a.dy; }; // 内側は、もう動かない
    await s.reveal({ role: 'button', name: '末尾' }); assert.equal((await s.find({ role: 'button', name: '末尾' }))[0].inView, true, `${h}: ${top}`);
  }
});
test('一時停止で待った後は、位置を読み直してから操作する', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let swapped = false, open = false, steps = 0; const taps = [];
  const at = (name, y) => ({ ...n('menuitem', name), rect: [0, y, 100, 20] });
  s.tree = async () => [{ ...root({ ...n('combobox', '色', { value: '緑' }), rect: [0, 0, 100, 20] }, ...(open ? [at('青', swapped ? 200 : 100), at('赤', swapped ? 100 : 200)] : [])), rect: [0, 0, 400, 800] }];
  s.ask = async (_op, a) => { taps.push(a.y); open = true; }; const step = async () => { if (++steps !== 2) return false; swapped = true; return true; };
  await s.select({ role: 'combobox', name: '色' }, '青', step); assert.deepEqual(taps, [10, 210]);
  // 画面を送る直前に待ったときも、同じ
  const r = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let y = 1500, n2 = 0; const sent = [];
  r.tree = async () => [{ ...root({ ...n('button', '送信'), rect: [0, y, 100, 20] }), rect: [0, 0, 400, 800] }]; r.ask = async (_op, a) => { sent.push(a); y += a.dy; };
  await r.reveal({ role: 'button', name: '送信' }, async () => { if (++n2 !== 2) return false; y = 300; return true; }); assert.equal(sent.length, 0);
  // 横の一覧を探している間に、キーボードが出て一覧が縮んでも、キーボードの上は送らない
  const q = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let kb = false, at3 = 0; const drags = [];
  q.tree = async () => [{ ...root({ ...n('', '', { sideways: true }, { ...n('button', `札 ${at3}`), rect: [0, 300, 90, 20] }), rect: [0, 300, 400, kb ? 100 : 400] }), rect: [0, 0, 400, 800] }, ...(kb ? [{ ...n('keyboard', ''), rect: [0, 400, 400, 400] }] : [])];
  q.scroll = async (a) => { drags.push(a.y); at3 = Math.min(3, at3 + 1); }; await q.seek({ text: 'ない' }, async () => { if (kb) return false; kb = true; return true; });
  assert.ok(drags.length); assert.ok(drags.every((v) => v < 400), drags.join());
  // 待っている間に一覧の縦の位置が変わっても、その一覧を探し直す
  const u = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let top = 300, at4 = 0;
  u.tree = async () => [{ ...root({ ...n('', '', { sideways: true }, { ...n('button', `札 ${at4}`), rect: [0, top, 90, 20] }), rect: [0, top, 400, 20] }), rect: [0, 0, 400, 800] }];
  u.scroll = async (a, b) => { if (a.y === b.y && Math.abs(a.y - top - 10) < 1) at4 = Math.max(0, Math.min(9, at4 + (a.x > b.x ? 1 : -1))); };
  await u.seek({ role: 'button', name: '札 4' }, async () => { if (top === 100) return false; top = 100; return true; }); assert.equal(at4, 4);
});
test('停止したら、画面を送るのをやめる', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let sent = 0, at = 0;
  s.tree = async () => [{ ...root({ ...n('', '', { sideways: true }, { ...n('button', `札 ${at}`), rect: [0, 300, 90, 20] }), rect: [0, 300, 400, 20] }, { ...n('text', `行 ${at}`), rect: [0, 500, 90, 20] }, { ...n('button', '遠い'), rect: [0, 9000 - at, 90, 20] }), rect: [0, 0, 400, 800] }];
  s.scroll = async () => { sent++; at++; }; const step = async () => { if (sent >= 2) throw new Error('停止'); return false; };
  await assert.rejects(s.seek({ text: 'ない' }, step), /停止/); assert.equal(sent, 2); sent = 0; await assert.rejects(s.reveal({ role: 'button', name: '遠い' }, step), /停止/); assert.equal(sent, 2);
});
test('文字も位置も同じページが続いても、識別子が違えば、送るのを続ける', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let page = 0;
  s.tree = async () => [{ ...root({ ...n('', '', { id: `row-${page}` }), rect: [0, 100, 400, 20] }), rect: [0, 0, 400, 800] }]; s.scroll = async (a, b) => { page = Math.max(0, Math.min(9, page + (a.y > b.y ? 1 : -1))); };
  await s.seek({ testId: 'row-7' }); assert.equal(page, 7);
});
test('大きさが負の、隠れた一覧の上では、画面を送らない', async () => {
  // Android は、キーボードの下などに隠れた部品の範囲を、負の高さで返すことがある
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); const sent = []; s.scroll = async (a) => { sent.push(a.y); };
  s.tree = async () => [{ ...root({ ...n('', '', { sideways: true }), rect: [0, 640, 400, -144] }), rect: [0, 0, 400, 800] }, { ...n('keyboard', ''), rect: [0, 517, 400, 283] }];
  await s.seek({ text: 'ない' }); assert.ok(sent.length); assert.ok(sent.every((y) => y > 0 && y < 517), sent.join());
});
test('モバイルの画像には画面全体が写るので、ほかのウィンドウや、ダイアログの後ろに伏せる値が見えていても気づく', async () => {
  const win = (name, p) => ({ ...root(n('text', name)), rect: [0, 0, 400, 800], package: p }); let all, dump;
  const w = (i, p, ty = 'BASE_APPLICATION', visible = true) => `  Window #${i} Window{a${i} u0 ${p}/x}:\n    mOwnerUid=1 package=${p} appop=NONE\n    mAttrs={(0,0)(fillxfill) ty=${ty} fmt=OPAQUE}\n    isOnScreen=${visible}\n    isVisible=${visible}\n`;
  const bars = w(0, 'com.android.systemui', 'NAVIGATION_BAR') + w(1, 'com.android.systemui', 'STATUS_BAR') + w(2, 'ime', 'INPUT_METHOD');
  const a = new AndroidAppSurface({ kind: 'android-app', path: 'x.apk' }, '/'); a.id = 'app'; a.rpc = { call: async (op) => { assert.equal(op, 'screen'); return all; } }; a.adb = { shell: async () => `WINDOW MANAGER WINDOWS\n${dump}` };
  const see = (list, text) => { all = list; dump = text; return a.shows(['ひみつ']); }; const app = win('メモ帳', 'app');
  assert.equal(await see([app], bars + w(3, 'app') + w(4, 'other', 'BASE_APPLICATION', false)), false); assert.equal(await see([app, win('通知: ひみつ', 'com.android.systemui')], bars + w(3, 'app')), true);
  assert.equal(await see([app], bars + w(3, 'app', 'APPLICATION') + w(4, 'app')), true, 'アプリ自身のダイアログの後ろ'); assert.equal(await see([app], bars + w(3, 'other') + w(4, 'app')), true, 'ほかのアプリ');
  const web = { ...root(n('webview', '', {}, n('dialog', '確認', {}, n('button', 'はい')))), package: 'app' }; assert.equal(await see([web], bars + w(3, 'app')), true, 'ウェブのダイアログの後ろ');
  assert.equal(await see([app], ''), true); assert.equal(await see(null, bars + w(3, 'app')), true, '読めないとき'); a.rpc = { call: async () => { throw new Error('x'); } }; assert.equal(await a.shows(['ひみつ']), true);
  const i = new IosAppSurface({ kind: 'ios-app', path: 'x.app' }, '/'); let over; i.ask = async (op) => op === 'tree' ? [win('メモ帳')] : over && [win(over)];
  over = '時計'; assert.equal(await i.shows(['ひみつ']), false); const ask = i.ask; i.ask = async (op) => op === 'tree' ? [root(n('webview', '', {}, n('', '', { value: '' }, n('', '確認, Webダイアログ', { value: '' }, n('button', 'はい')))))] : ask(op); assert.equal(await i.shows(['ひみつ']), true, 'ウェブのダイアログの後ろ'); i.ask = ask;
  const web2 = () => root(n('webview', '', {}, n('', '', { value: '' }, n('', '確認, Webダイアログ', { value: '' }, n('button', 'はい'))))); i.ask = async (op) => op === 'tree' ? [root(n('dialog', '許可しますか'))] : [web2()]; assert.equal(await i.shows(['ひみつ']), true, 'OS の警告の後ろの、ウェブのダイアログ'); i.ask = ask; over = '通知: ひみつ'; assert.equal(await i.shows(['ひみつ']), true); over = null; assert.equal(await i.shows(['ひみつ']), true);
});
test('macOS のウェブの画面でダイアログが開いている間は、後ろを読めないので、見えているとみなす', async () => {
  const s = new MacAppSurface({ kind: 'mac-app', path: 'x.app' }, 'x', '/'); let role; s.tree = async () => [{ ...root(n('webview', '', {}, n(role, '確認', {}, n('button', 'はい')))), role: 'window' }];
  role = ''; assert.equal(await s.shows(['ひみつ']), false); role = 'dialog'; assert.equal(await s.shows(['ひみつ']), true);
  const zero = (kid) => [{ ...root(n('webview', '', {}, { ...n('dialog', '確認', {}, { ...n('button', 'はい'), rect: kid }), rect: [0, 0, 0, 0] })), role: 'window' }];
  s.tree = async () => zero([10, 10, 50, 20]); assert.equal(await s.shows(['ひみつ']), true, '大きさのない入れ物'); s.tree = async () => zero([0, 0, 0, 0]); assert.equal(await s.shows(['ひみつ']), false, '閉じたまま残っているもの');
});
test('iOS: ウィジェットの中身は、画面での位置に直し、間に大きさのない入れ物があっても1つに数える', () => {
  const at = (rect, ...children) => ({ role: '', name: '', id: '', rect, enabled: true, children }), word = { ...at([42, 72, 80, 20]), role: 'text', name: '入口' };
  const home = at([0, 0, 402, 874], at([0, 0, 402, 874], at([0, 0, 0, 0], at([24, 289, 168, 191], at([26, 291, 164, 164], at([0, 0, 164, 164], at([0, 0, 164, 164], word)))), { ...at([28, 88, 68, 91]), role: 'img', name: '別のアプリ' })));
  const found = findInTree([placeRemote(home)], { text: '入口' }); assert.equal(found.length, 1); assert.deepEqual(found[0].rect, { x: 68, y: 363, width: 80, height: 20 });
  assert.deepEqual(findInTree([placeRemote(home)], { role: 'img', name: '別のアプリ' })[0].rect, { x: 28, y: 88, width: 68, height: 91 }, 'ほかのものは動かさない');
});
test('iOS: 共有シートの中身も、シートの場所を足した位置で押す', async () => {
  const at = (rect, ...children) => ({ role: '', name: '', id: '', rect, enabled: true, children }), cell = { ...at([195, 125, 82, 122]), role: 'listitem', name: 'メモ帳' };
  const i = new IosAppSurface({ kind: 'ios-app', path: 'x.app' }, '.'); i.id = 'com.example.browser'; i.ask = async () => [at([0, 0, 402, 874], { ...at([9, 478, 384, 387], at([9, 478, 384, 387], at([0, 0, 384, 387], at([18, 125, 347, 122], cell)))), role: 'dialog' })];
  const [f] = await i.find({ role: 'listitem', name: 'メモ帳' }); assert.deepEqual(f.rect, { x: 204, y: 603, width: 82, height: 122 }); assert.equal(f.inView, true); assert.equal(f.coveredBy, undefined);
});
test('iOS: 折れた線と、ホーム画面の長押しからホームへ戻るまでだけ、内部の機能で送る', async () => {
  const s = new IosAppSurface({ kind: 'ios-app', path: 'x' }, '.'), sent = []; s.id = 'app'; s.rpc = { call: async (op, a) => { sent.push([op, a.app, a.points?.length ?? 0]); } }; const p = { x: 1, y: 2 }, home = s.outside.app('home');
  await s.trace([p, p]); await s.trace([p, p, p]); await s.longPress(p, 1); await home.tap(p); await home.longPress(p, 1); await home.tap(p); await s.tap(p); await s.outside.home(); await home.tap(p);
  const b = 'com.apple.springboard'; assert.deepEqual(sent, [['drag', 'app', 0], ['path', 'app', 3], ['press', 'app', 0], ['tap', b, 0], ['path', b, 1], ['path', b, 1], ['tap', 'app', 0], ['home', 'app', 0], ['tap', b, 0]]);
});
test('iOS: アプリが自分で描く部品の位置は、動かさない', async () => {
  const at = (rect, ...children) => ({ role: 'button', name: '', id: '', rect, enabled: true, children }), root = at([0, 0, 402, 874], at([0, 91, 402, 700], at([0, 91, 402, 700], at([20, 100, 80, 40])), at([0, 0, 402, 91])));
  assert.deepEqual(placeRemote(root), root);
});
test('iOS: 二度押しは、ウェブの画面の上だけ、内部の機能で送る', async () => {
  const at = (role, rect, ...children) => ({ role, name: '', id: '', rect, enabled: true, children }), s = new IosAppSurface({ kind: 'ios-app', path: 'x' }, '.'), sent = []; s.id = 'app';
  s.ask = async (op, a) => { if (op === 'tree') return [at('', [0, 0, 400, 800], at('button', [0, 0, 400, 100]), at('webview', [0, 100, 400, 700]))]; sent.push([op, a.web]); };
  await s.doubleTap({ x: 10, y: 50 }); await s.doubleTap({ x: 10, y: 150 }); assert.deepEqual(sent, [['doubleTap', false], ['doubleTap', true]]);
});
test('Android: 文字を選んだときのつまみと帯を、ダイアログとみなさない', async () => {
  const at = (rect, over = {}, ...children) => ({ package: 'app', name: '', id: '', rect, enabled: true, children, ...over }), b = (name, rect, id = '') => at(rect, { role: 'button', name, id });
  const bar = at([0, 600, 980, 160], {}, b('Copy', [477, 630, 142, 126], 'floating_toolbar_menu_item_text')), grip = at([216, 846, 116, 105]), main = at([0, 0, 1080, 2400], {}, b('追加', [800, 1400, 200, 100])), ask = at([100, 900, 880, 500], {}, b('はい', [200, 1200, 200, 100])), list = at([200, 1000, 600, 300], {}, b('赤', [220, 1020, 200, 100]));
  const covered = async (...roots) => { const s = new AndroidAppSurface({ kind: 'android-app', path: 'x' }, '.'); s.id = 'app'; s.screen = [1080, 2400]; s.rpc = { call: async () => structuredClone(roots) }; const all = await s.tree(); return Object.fromEntries(['Copy', '追加', 'はい', '赤'].flatMap((name) => findInTree(all, { role: 'button', name }).map((f) => [name, !!f.coveredBy]))); };
  assert.deepEqual(await covered(bar, grip, grip, main), { Copy: false, 追加: false }); assert.deepEqual(await covered(ask, main), { 追加: true, はい: false }); assert.deepEqual(await covered(list, ask, main), { 追加: true, はい: true, 赤: false }, 'いちばん手前だけを押せる');
});
test('選択欄から手前に開いた一覧の中身は、欄やウィンドウの外にあっても見えている。一覧の外に送られた分は見えていない', () => {
  const n = (role, name, rect, more = {}, ...children) => ({ role, name, id: '', rect, enabled: true, children, ...more });
  const list = n('', '', [10, 90, 50, 60], { clips: true, floating: true }, n('option', '青', [11, 95, 40, 20]), n('option', '緑', [11, 125, 40, 20]), n('option', '紫', [11, 155, 40, 20]));
  const roots = [n('window', '', [0, 0, 200, 100], {}, n('webview', '', [0, 0, 200, 100], { clips: true }, n('combobox', '色', [10, 70, 50, 20], {}, list)))];
  const look = (name) => { const [f] = findInTree(roots, { any: name }); return [f.inView, f.offscreen, f.outside]; };
  assert.deepEqual(look('緑'), [true, false, undefined]); assert.deepEqual(look('紫').slice(0, 2), [false, true]);
});
test('ダイアログが重なったら、手前のものだけを押せる', () => {
  y = 0; const box = (name, button, more = {}, ...kids) => ({ ...n('dialog', name, {}, n('button', button), ...kids), rect: [50, 50, 200, 400], ...more }), covered = (r, name) => findInTree(r, { any: name })[0].coveredBy;
  // 並び順が分かる OS は、手前から順に並べ、手前のものに印を付ける
  const r = [box('上書きの確認', 'はい', { front: true }), box('保存', '決める'), root(n('button', '追加'), box('画面の中の確認', '続ける'))];
  assert.equal(covered(r, 'はい'), undefined); for (const k of ['決める', '追加', '続ける']) assert.match(covered(r, k), /上書きの確認/);
  // 手前のダイアログの中で、さらに開いたもの。印のない OS では、後から出てくるものほど手前
  const inner = [box('手前', '外', { front: true }, box('中の確認', '内')), box('後ろ', '決める')]; assert.equal(covered(inner, '内'), undefined); assert.match(covered(inner, '外'), /中の確認/);
  assert.match(covered([box('甲', 'あ'), box('乙', 'い')], 'あ'), /乙/);
});
