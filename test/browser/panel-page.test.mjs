import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const SHOTS = process.env.SHOTS; // 見た目の確認用に、画像を残すフォルダ
const url = pathToFileURL(path.join(import.meta.dirname, '..', '..', 'ui', 'panel.html')).href;
const base = { project: '見本', phase: 'idle', preparing: '', mode: 'run', speed: 1, progress: { index: 0, total: 0 }, catalog: [{ id: '1', title: 'いち', items: [{ id: '1-1', title: '見る' }, { id: '1-2', title: '触る', manual: true }] }, { id: '2', title: 'に', items: [{ id: '2-1', title: '頼む', manual: true }, { id: '2-2', title: '待つ', manual: true }] }, { id: '3', title: 'さん', items: [{ id: '3-1', title: '読む' }] }], choices: { target: [{ value: 'x', label: 'X' }], app: [], view: [], services: [] }, options: { target: 'x', services: {} } };
const current = { id: '1-2', title: '触る', stepIndex: 1, operation: '画面を触る', expect: '変わる', detail: '' };
/** パネルのページだけを開き、状態を渡して、見え方と送る命令を確かめる */
async function open(t) {
  const browser = await chromium.launch({ channel: 'chrome' }); t.after(() => browser.close()); const p = await browser.newPage({ viewport: { width: 420, height: 900 } });
  await p.addInitScript(() => { window.sent = []; window.anomalyhunt = { send: (x) => window.sent.push(x), onState: (f) => { window.show = f; } }; }); await p.goto(url);
  return { p, show: async (s, name) => { await p.evaluate((x) => window.show(x), { ...base, ...s }); if (SHOTS && name) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
}
test('終わったら、結果・理由・閉じてよいことを出し、実行中は出さない', async (t) => {
  const { p, show } = await open(t); const box = p.locator('#outcome'); const outcome = (text, none = false, notes = []) => ({ phase: 'finished', current, outcome: { text, none, notes } });
  await show({}); assert.ok(await box.isHidden()); await show({ phase: 'running', current }); assert.ok(await box.isHidden()); assert.equal(await p.textContent('#opTitle'), 'いまの操作');
  await show(outcome('成功 2（3.0 秒）'), 'good'); assert.match(await box.innerText(), /成功 2（3.0 秒）[^]*閉じてかまいません/); assert.equal(await box.getAttribute('data-result'), 'good'); assert.equal(await p.textContent('#opTitle'), '最後の操作');
  await show(outcome('成功 1・失敗 1・対象外 1（3.0 秒）', false, [{ id: '1-1', result: 'failed', message: '「あ」が見えません（8 秒待ちました）' }, { id: '1-2', result: 'skipped', message: 'カメラがありません' }]), 'bad');
  assert.match(await box.innerText(), /1-1（失敗）: 「あ」が見えません[^]*1-2（対象外）: カメラがありません/); assert.equal(await box.getAttribute('data-result'), 'bad'); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '横にはみ出さない');
  await show(outcome('対象外 2（0.0 秒）', true), 'none'); assert.match(await box.innerText(), /1件も動かしていません/); assert.equal(await box.getAttribute('data-result'), 'bad'); await show({ phase: 'running', current }); assert.ok(await box.isHidden());
});
test('一覧の行から続けて動かす。すべて manual のカテゴリは、押したときだけ動かす', async (t) => {
  const { p, show } = await open(t); await show({}); const press = async (id) => { await p.click(`[data-pick="${id}"]`); return p.evaluate(() => window.sent.at(-1).selectors); };
  assert.deepEqual(await press('1'), ['1-1', '3-1']); assert.deepEqual(await press('2'), ['2-1', '2-2', '3-1']); assert.deepEqual(await press('1-2'), ['1-2', '3-1']); assert.deepEqual(await press('2-2'), ['2-2', '3-1']);
});
