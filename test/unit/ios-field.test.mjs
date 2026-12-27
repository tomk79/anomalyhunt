import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IosAppSurface } from '../../dist/surfaces/ios-app.js';

/** 値がないときはプレースホルダーを返す、iOS の入力欄のまね。空の欄で Backspace を押すと、宛先が1つ消える */
function field({ value = '', placeholder = '宛先', secret = false, lose = false, max = Infinity, floor = '', at } = {}) {
  const s = new IosAppSurface({ kind: 'ios-app', path: 'x.app' }, '/'); const st = { value, chips: 3, lost: false };
  const shown = () => !st.value ? placeholder : secret ? '•'.repeat([...st.value].length) : st.value;
  s.ask = async (op, a) => {
    if (op === 'tree') return [{ role: '', name: '', id: '', enabled: true, rect: [0, 0, 400, 800], children: st.lost ? [] : [{ role: 'textbox', name: '欄', id: '', enabled: true, placeholder, value: shown(), secret: secret || undefined, rect: [10, 10, 200, 30], children: [] }] }];
    if (op === 'type') { if ([...st.value].length < max) st.value += a.text; if (lose) st.lost = true; }
    if (op === 'clear') { // at は、欄を押したときにカーソルが入る場所。その後ろは残る
      const c = [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(st.value)].map((x) => x.segment), k = Math.min(at ?? c.length, c.length); if (a.count > k && !(c.length - k)) st.chips -= a.count - k; st.value = [...c.slice(0, Math.max(0, k - a.count)), ...c.slice(k)].join('') || floor; if (lose) st.lost = true; }
  };
  const fill = async (text) => { const [f] = await s.find({ role: 'textbox' }); await s.clearFocused(f, text); for (const c of text) await s.type(c); };
  return { st, fill };
}
test('空の欄に、削除キーを送らない', async () => {
  const { st, fill } = field(); await fill('山田'); assert.deepEqual([st.value, st.chips], ['山田', 3]);
  const b = field(); await b.fill('宛先'); assert.deepEqual([b.st.value, b.st.chips], ['宛先', 3]);
});
test('プレースホルダーと同じ値が入っていても、消してから入れる', async () => {
  const { st, fill } = field({ value: '宛先' }); await fill('山田'); assert.deepEqual([st.value, st.chips], ['山田', 3]);
  const same = field({ value: '宛先' }); await same.fill('宛先'); assert.equal(same.st.value, '宛先');
  const one = field({ value: '名', placeholder: '名' }); await one.fill('名前'); assert.equal(one.st.value, '名前');
});
test('ふつうの値と、長いパスワードを、残さずに消す', async () => {
  const a = field({ value: '前の値' }); await a.fill('次'); assert.equal(a.st.value, '次');
  const b = field({ value: 'x'.repeat(70), placeholder: '暗証', secret: true }); await b.fill('abc'); assert.deepEqual([b.st.value, b.st.chips], ['abc', 3]);
  const c = field({ placeholder: '暗証', secret: true }); await c.fill('abc'); assert.deepEqual([c.st.value, c.st.chips], ['abc', 3]);
});
test('伏せ字と同じプレースホルダーでも、前のパスワードを残さない', async () => {
  const a = field({ value: 'password', placeholder: '••••••••', secret: true }); await a.fill('abc'); assert.equal(a.st.value, 'abc');
  const b = field({ placeholder: '••••••••', secret: true }); await b.fill('abc'); assert.deepEqual([b.st.value, b.st.chips], ['abc', 3]);
});
test('消えたかを確かめられなければ、失敗にする', async () => {
  await assert.rejects(field({ value: 'x'.repeat(70), secret: true, lose: true }).fill('abc'), { name: 'CheckError' });
  await assert.rejects(field({ value: '宛先', lose: true }).fill('山田'), { name: 'CheckError' });
});
test('区別できない欄を空にする指示では、文字を入れずに失敗にする', async () => {
  for (const value of ['', '宛先']) { const { st, fill } = field({ value }); await assert.rejects(fill(''), { name: 'CheckError' }); assert.deepEqual([st.value, st.chips], [value, 3]); }
});
test('文字数の制限で、確かめるための文字が入らなければ、失敗にする', async () => {
  await assert.rejects(field({ value: '1234', placeholder: '1234', max: 4 }).fill('5678'), { name: 'CheckError' });
});
test('カーソルが途中に入っても、後ろを残さない', async () => {
  const { st, fill } = field({ value: 'あ'.repeat(50), at: 20 }); await fill('次'); assert.equal(st.value, '次');
});
test('空にならない作りの欄では、止まらずに続ける', async () => {
  const { st, fill } = field({ value: '500', placeholder: '', floor: '0' }); await fill('7'); assert.equal(st.value, '07');
});
test('いくつもの符号でできた絵文字を消しても、余分な削除キーを送らない', async () => {
  const { st, fill } = field({ value: '👨‍👩‍👧‍👦が' }); await fill('山田'); assert.deepEqual([st.value, st.chips], ['山田', 3]);
});
