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
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()); t.after(() => browser.close()); const p = await browser.newPage({ viewport: { width: 420, height: 900 } });
  await p.addInitScript(() => { window.sent = []; window.anomalyhunt = { send: (x) => window.sent.push(x), onState: (f) => { window.show = f; }, onPlayKey: (f) => { window.pressKey = f; } }; }); await p.goto(url);
  return { p, show: async (s, name, key) => { await p.evaluate(([x, k]) => window.show(x, k), [{ ...base, ...s }, key]); if (SHOTS && name) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
}
test('終わったら、結果・理由・閉じてよいことを出し、実行中は出さない', async (t) => {
  const { p, show } = await open(t); const box = p.locator('#outcome'); const outcome = (text, none = false, notes = []) => ({ phase: 'finished', current, outcome: { text, none, notes } });
  await show({}); assert.ok(await box.isHidden()); await show({ phase: 'running', current }); assert.ok(await box.isHidden()); assert.equal(await p.textContent('#opTitle'), 'いまの操作');
  await show(outcome('成功 2（3.0 秒）'), 'good'); assert.match(await box.innerText(), /成功 2（3.0 秒）[^]*閉じてかまいません/); assert.equal(await box.getAttribute('data-result'), 'good'); assert.ok(await p.isHidden('#step-info'), '最後の操作を残さない'); assert.equal(await p.textContent('#itemId'), '－'); assert.equal(await p.locator('#catalog [aria-current]').count(), 0); assert.ok(await p.isEnabled('#anomaly'), '最後の画面の異変は、終わった後も残せる');
  await show(outcome('成功 1・失敗 1・対象外 1（3.0 秒）', false, [{ id: '1-1', result: 'failed', message: '「あ」が見えません（8 秒待ちました）' }, { id: '1-2', result: 'skipped', message: 'カメラがありません' }]), 'bad');
  assert.match(await box.innerText(), /1-1（失敗）: 「あ」が見えません[^]*1-2（対象外）: カメラがありません/); assert.equal(await box.getAttribute('data-result'), 'bad'); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '横にはみ出さない');
  await show(outcome('対象外 2（0.0 秒）', true), 'none'); assert.match(await box.innerText(), /1件も動かしていません/); assert.equal(await box.getAttribute('data-result'), 'bad'); await show({ phase: 'running', current }); assert.ok(await box.isHidden());
});
test('一覧の行から続けて動かす。すべて manual のカテゴリは、押したときだけ動かす', async (t) => {
  const { p, show } = await open(t); await show({}); const press = async (id) => { await p.click(`[data-pick="${id}"]`); return p.evaluate(() => window.sent.at(-1).selectors); };
  assert.deepEqual(await press('1'), ['1-1', '3-1']); assert.deepEqual(await press('2'), ['2-1', '2-2', '3-1']); assert.deepEqual(await press('1-2'), ['1-2', '3-1']); assert.deepEqual(await press('2-2'), ['2-2', '3-1']);
});
const PARTS = ['#status', '#play', '#step', '[data-speed="1"]', '#openSettings', '#catalog', '#anomaly', '#openRecords'];
const long = '長い文が続きます。'.repeat(60);
const crowded = { ...base, catalog: [{ id: '1', title: 'いち', items: Array.from({ length: 60 }, (_, i) => ({ id: `1-${i + 1}`, title: `${i + 1}つ目 ${'長い題名'.repeat(6)}` })) }], choices: { ...base.choices, services: Array.from({ length: 8 }, (_, i) => ({ name: `s${i}`, modes: [{ value: 'a', label: `代替${long}` }] })) }, options: { target: 'x', services: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`s${i}`, 'a'])) } };
test('中身の量や状態が変わっても、ボタンと区画の位置が動かず、それぞれの中でスクロールする', async (t) => {
  const rects = (p) => p.evaluate((list) => list.map((q) => { const { x, y, width, height } = document.querySelector(q).getBoundingClientRect(); return [q, x, y, width, height].join(' '); }), PARTS);
  const states = [
    [{}, 'idle'], [{ phase: 'running', current }, 'running'], [{ phase: 'running', mode: 'pause', current: { ...current, title: long, operation: long, expect: long, detail: long, byHand: true } }, 'long'],
    [{ phase: 'failed', current, notice: long, problem: { title: '期待した結果になりませんでした', message: long, hints: [long] } }, 'failed'],
    [{ phase: 'finished', current, outcome: { text: '成功 1', none: false, notes: Array.from({ length: 30 }, (_, i) => ({ id: `1-${i}`, result: 'failed', message: long })) } }, 'finished'],
  ];
  // 条件の値は、最初に届いた状態で決まる。だから、短い見本と長い見本は、別に開く
  const few = await open(t), many = await open(t); const { p } = many;
  for (const [width, height] of [[380, 900], [320, 600]]) {
    for (const x of [few, many]) await x.p.setViewportSize({ width, height });
    await few.show({}); const first = await rects(few.p);
    for (const [x, more] of [[few, {}], [many, crowded]]) for (const [s, name] of states) {
      const label = `fixed-${name}-${x === few ? 'few' : 'many'}-${width}x${height}`; await x.show({ ...more, ...s }, label); assert.deepEqual(await rects(x.p), first, label);
      assert.deepEqual(await x.p.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, document.documentElement.scrollHeight <= innerHeight]), [true, true], 'パネル全体は、はみ出さない');
    }
  }
  const tops = await p.evaluate(() => ['status', 'controls', 'conditions', 'catalog', 'recording'].map((id) => document.getElementById(id).getBoundingClientRect().top)); assert.deepEqual(tops, tops.toSorted((a, b) => a - b), '決めた順に並ぶ');
  await many.show({ ...crowded, ...states[3][0] }); assert.ok((await p.textContent('#conditionList')).includes(`s7: 代替${long}`), '長い条件の値を出している');
  assert.deepEqual(await p.evaluate(() => ['#now', '#conditions .scroll', '#catalog'].map((q) => { const e = document.querySelector(q); return e.scrollHeight > e.clientHeight; })), [true, true, true]);
  assert.ok(await p.isVisible('#failButtons')); await p.click('[data-cmd="retry"]'); assert.equal(await p.evaluate(() => window.sent.at(-1).type), 'retry');
  const [a, b, play] = await Promise.all(['#anomaly', '#openRecords', '#play'].map((q) => p.locator(q).boundingBox())); assert.deepEqual([a.width, a.height, a.y], [b.width, b.height, b.y], '「異変！」は「記録の一覧」と同じ大きさ'); assert.ok(play.height > a.height);
  assert.equal(await p.getAttribute('#step', 'aria-label'), 'コマ送り');
});
test('一時停止のキーの表示が変わっても、ボタンの位置が動かず、はみ出さない。押せないときはキーも効かない', async (t) => {
  const { p, show } = await open(t); const box = () => p.evaluate(() => ['play', 'step'].map((id) => { const { x, y, width, height } = document.getElementById(id).getBoundingClientRect(); return [x, y, width, height]; }));
  const press = () => p.evaluate(() => { window.sent = []; window.pressKey(); return window.sent; }); const running = { phase: 'running', current };
  for (const width of [380, 320]) {
    await p.setViewportSize({ width, height: 700 }); await show({}); const first = await box(); assert.ok(await p.isHidden('#playKey')); assert.deepEqual(await press(), [], '始めるのには使わない');
    for (const [key, mode] of [[true, 'run'], [true, 'pause'], [false, 'run'], [false, 'pause']]) {
      await show({ ...running, mode }, `key-${key}-${mode}-${width}`, key); assert.deepEqual(await box(), first); assert.ok(await p.isVisible('#playKey')); assert.equal(await p.getAttribute('#play', 'aria-keyshortcuts'), key ? process.platform === 'darwin' ? 'Alt+Space' : 'Control+Alt+Space' : null);
      assert.ok(await p.evaluate(() => { const b = document.getElementById('play'), a = b.getBoundingClientRect(); return [...b.querySelectorAll('svg, .label')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= a.left && r.right <= a.right && r.top >= a.top && r.bottom <= a.bottom; }); }), 'ボタンからはみ出さない');
    }
  }
  await show(running, undefined, true); assert.deepEqual(await press(), [{ type: 'pause' }]); await show({ ...running, mode: 'pause' }, undefined, true); assert.deepEqual(await press(), [{ type: 'resume' }]);
  await show({ ...running, asking: { id: 1, title: '作りますか', message: '', yes: 'はい', no: 'いいえ' } }, undefined, true); assert.deepEqual(await press(), []);
});
test('動いている行を見える位置に出す。一覧にポインターがある間は動かさない', async (t) => {
  const { p, show } = await open(t); const at = (id) => ({ ...crowded, phase: 'running', current: { ...current, id } }); const top = () => p.evaluate(() => document.getElementById('catalog').scrollTop);
  await show(at('1-1')); assert.equal(await top(), 0); await show(at('1-40')); const moved = await top(); assert.ok(moved > 0);
  await p.hover('#catalog'); await show(at('1-60')); assert.equal(await top(), moved);
});
test('条件は値だけを出し、モーダルで変える。やめれば変わらず、実行中に変えたら、次からだと示す', async (t) => {
  const { p, show } = await open(t); const s = { choices: { ...base.choices, target: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }], services: [{ name: 'pay', modes: [{ value: 'a', label: '代替' }, { value: 'b', label: '本物に近い' }] }] }, options: { target: 'x', services: { pay: 'a' } } };
  const list = () => p.locator('#conditionList li').allTextContents(); await show(s); assert.deepEqual(await list(), ['実行先: X', '外部サービス: pay: 代替']); assert.equal(await p.locator('select').count(), 0);
  for (const leave of [() => p.click('#cancelSettings'), () => p.keyboard.press('Escape')]) { await p.click('#openSettings'); await p.selectOption('#opt-target', 'y'); await leave(); assert.ok(await p.isHidden('#settings')); assert.deepEqual(await list(), ['実行先: X', '外部サービス: pay: 代替']); }
  await show({ ...s, phase: 'running', current }); assert.ok(await p.isHidden('#later')); await p.click('#openSettings'); await p.selectOption('#opt-target', 'y'); await p.selectOption('#opt-service-pay', 'b'); if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'settings.png') }); await p.click('#applySettings');
  assert.deepEqual(await list(), ['実行先: Y', '外部サービス: pay: 本物に近い']); assert.ok(await p.isVisible('#later'));
  await show({ ...s, phase: 'running', current }); assert.deepEqual(await list(), ['実行先: Y', '外部サービス: pay: 本物に近い'], '状態が届いても、選んだ条件を戻さない');
  await p.click('[data-pick="3-1"]'); const { options } = await p.evaluate(() => window.sent.at(-1)); assert.deepEqual(options, { services: { pay: 'b' }, target: 'y' }); await show({ ...s, options, phase: 'running', current }); assert.ok(await p.isHidden('#later'));
});
test('記録・下書き・質問はモーダルで開き、知らせもその中に出す。Esc は閉じるボタンと同じ。下書きと質問は Esc で閉じない', async (t) => {
  const { p, show } = await open(t); const last = () => p.evaluate(() => window.sent.at(-1)); const count = () => p.evaluate(() => window.sent.length);
  const record = { id: 'r', dir: '.anomalyhunt/records/r', at: '2026-12-30T00:00:00.000Z', itemId: '1-2', stepIndex: 1, operation: '画面を触る', memo: '', screenshotUrl: null, noScreenshot: '伏せる値が見えていたため', saved: false };
  const paused = { phase: 'running', mode: 'pause', current }; const records = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, at: record.at, itemId: '1-2', title: '長い題名'.repeat(8) }));
  await show(paused); assert.ok(await p.isHidden('#sheet')); await show({ ...paused, records, notice: '記録を削除しました' }, 'records'); assert.ok(await p.isVisible('#sheetNotice')); assert.ok(await p.isVisible('[data-cmd="closeRecords"]'));
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await p.keyboard.press('Escape'); assert.deepEqual(await last(), { type: 'closeRecords' }); assert.ok(await p.isVisible('#sheet'), '閉じるかは状態で決まる');
  await show({ ...paused, record }, 'record'); assert.equal(await p.evaluate(() => document.activeElement.id), 'memo'); await p.fill('#memo', '書きかけ'); await p.keyboard.press('Escape'); assert.deepEqual(await last(), { type: 'closeRecord', memo: '書きかけ' });
  await show({ ...paused, record, removing: records[0] }, 'removing'); assert.equal(await p.evaluate(() => document.activeElement.id), 'cancelRemove'); await p.keyboard.press('Escape'); assert.deepEqual(await last(), { type: 'cancelRemove' });
  const n = await count(); await show({ ...paused, record, draft: { kind: 'issue', title: '件名', body: '本文', destination: 'o/r', notes: [], canSend: true } }, 'draft'); await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); assert.equal(await count(), n); assert.ok(await p.isVisible('#draft'));
  await show({ phase: 'preparing', current }); assert.ok(await p.isHidden('#sheet')); await show({ phase: 'preparing', current, asking: { id: 7, title: '作りますか？', message: long, yes: 'はい', no: 'いいえ' } }, 'asking');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'answerNo'); await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); assert.equal(await count(), n); await p.click('#answerNo'); assert.deepEqual(await last(), { type: 'answer', id: 7, yes: false });
  await show({ phase: 'preparing', current }); assert.ok(await p.isHidden('#asking'));
});
test('押せるものの一覧ではない区画にも Tab で入り、キーボードで終わりまで読める', async (t) => {
  const { p, show } = await open(t); const end = (q) => p.waitForFunction((x) => { const e = document.querySelector(x); return document.activeElement === e && e.scrollTop > 0 && e.scrollTop + e.clientHeight >= e.scrollHeight - 1; }, q, { timeout: 5000 });
  const reach = async (q) => { for (let i = 0; i < 20 && !await p.evaluate((x) => document.activeElement === document.querySelector(x), q); i++) await p.keyboard.press('Tab'); await p.keyboard.press('End'); await end(q); };
  // 新しい Chrome は印がなくても Tab で入れるので、古い Electron のために、印そのものも確かめる
  assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.scroll')].filter((e) => !e.hasAttribute('tabindex')).map((e) => e.id)), ['catalog', 'options', 'recordRows'], 'この3つは、押せるものの一覧なので要らない');
  await p.setViewportSize({ width: 380, height: 600 }); const s = { ...crowded, phase: 'running', current: { ...current, operation: long, expect: long } }; await show(s); await reach('#now'); await reach('#conditions .scroll');
  await show({ ...s, asking: { id: 1, title: '作りますか？', message: long, yes: 'はい', no: 'いいえ' } }); await reach('#asking .scroll'); await show(s);
  await show({ ...s, draft: { kind: 'issue', title: '件名', body: '本文', destination: 'o/r', notes: [long], canSend: true } }); await reach('#draft .scroll');
});
test('モーダルが重なったら、Esc は手前だけに効く', async (t) => {
  const { p, show } = await open(t); const s = { phase: 'running', mode: 'pause', current, choices: { ...base.choices, target: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] } }; const last = () => p.evaluate(() => window.sent.at(-1));
  await show(s); await p.click('#openRecords'); await p.click('#openSettings'); await p.selectOption('#opt-target', 'y'); await show({ ...s, records: [] });
  await p.keyboard.press('Escape'); assert.deepEqual(await last(), { type: 'closeRecords' }); assert.ok(await p.isVisible('#settings'), '後ろの、変えかけの条件を閉じない');
  await show(s); assert.equal(await p.inputValue('#opt-target'), 'y'); await p.click('#applySettings'); assert.match(await p.textContent('#conditionList'), /Y/); assert.ok(await p.isHidden('#settings'));
});
test('選んでいる速度と、動いている行は、ポインターを載せても文字が読める', async (t) => {
  const { p, show } = await open(t); await show({ phase: 'running', current }); const look = (q) => p.evaluate((x) => { const c = getComputedStyle(document.querySelector(x)); return [c.backgroundColor, c.color]; }, q);
  await p.hover('[data-speed="1"]'); assert.deepEqual(await look('[data-speed="1"]'), ['rgb(58, 58, 56)', 'rgb(255, 255, 255)']); if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'hover-speed.png') });
  await p.hover('[data-pick="1-2"]'); assert.deepEqual(await look('[data-pick="1-2"]'), ['rgb(240, 200, 0)', 'rgb(22, 22, 22)']); if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'hover-current.png') });
});
test('モーダルの右上のボタンで閉じる。お知らせが出ても位置は動かない。記録の削除は、メニューの中に赤で出す', async (t) => {
  const { p, show } = await open(t); const last = () => p.evaluate(() => window.sent.at(-1)); const s = { phase: 'running', mode: 'pause', current }; const records = [];
  const record = { dir: '.anomalyhunt/records/r', at: '2026-12-30T00:00:00.000Z', itemId: '1-2', stepIndex: 1, operation: '画面を触る', memo: '', screenshotUrl: null, saved: false }; const draft = { kind: 'issue', title: '件名', body: '本文', destination: 'o/r', notes: [], canSend: true };
  const x = p.locator('dialog[open] [aria-label="閉じる"]:visible'); const place = async () => { const { x: left, y } = await x.boundingBox(); return [left, y]; };
  let first; for (const [more, sent] of [[{ records }, { type: 'closeRecords' }], [{ record }, { type: 'closeRecord', memo: '' }], [{ record, removing: { id: 'r', at: record.at, itemId: '1-2', title: '題名' } }, { type: 'cancelRemove' }], [{ record, draft }, { type: 'cancelDraft' }]]) {
    for (const notice of [undefined, long]) { await show({ ...s, ...more, notice }, notice && `corner-${sent.type}`); assert.equal(await x.count(), 1); first ??= await place(); assert.deepEqual(await place(), first, sent.type); }
    await x.click(); assert.deepEqual(await last(), sent);
  }
  await show(s); await p.click('#openSettings'); await x.click(); assert.ok(await p.isHidden('#settings'));
  await show({ ...s, record }); assert.equal(await p.locator('#record button:visible', { hasText: /保存|削除|^閉じる$/ }).count(), 0);
  await p.click('#openMenu'); assert.equal(await p.evaluate(() => document.activeElement.id), 'removeRecord'); assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('removeRecord')).color), 'rgb(179, 38, 30)'); if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'menu.png') });
  const [b, m] = await Promise.all(['#openMenu', '#recordMenu'].map((q) => p.locator(q).boundingBox())); assert.ok(m.y >= b.y + b.height && m.y < b.y + b.height + 12 && Math.abs(m.x + m.width - b.x - b.width) < 12, 'ボタンのすぐ下に出る');
  const n = await p.evaluate(() => window.sent.length); await p.keyboard.press('Escape'); assert.ok(await p.isHidden('#recordMenu')); assert.equal(await p.evaluate(() => window.sent.length), n, 'Esc は、先にメニューだけを閉じる');
  for (const [key, to] of [['Tab', '閉じる'], ['Shift+Tab', '修正の依頼文を作る']]) { await p.focus('#openMenu'); await p.keyboard.press('Enter'); assert.equal(await p.evaluate(() => document.activeElement.id), 'removeRecord'); await p.keyboard.press(key); assert.ok(await p.isHidden('#recordMenu'), `${key} で離れたら閉じる`); assert.equal(await p.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent), to); }
  await p.fill('#memo', '書きかけ'); await p.click('#openMenu'); await p.click('#removeRecord'); assert.deepEqual(await p.evaluate(() => window.sent.slice(-2)), [{ type: 'saveMemo', memo: '書きかけ' }, { type: 'askRemove', id: 'r' }]); assert.ok(await p.isHidden('#recordMenu'));
});
test('メモは、打つ手が止まったら自動で保存する。閉じるときは二重に送らない', async (t) => {
  const { p, show } = await open(t); const s = { phase: 'running', mode: 'pause', current }; const record = { dir: '.anomalyhunt/records/r', at: '2026-12-30T00:00:00.000Z', itemId: '1-2', stepIndex: 1, operation: '画面を触る', memo: '', screenshotUrl: null, saved: false };
  await show({ ...s, record }); await p.locator('#memo').pressSequentially('消えた', { delay: 30 }); await p.waitForFunction(() => window.sent.length > 0); assert.deepEqual(await p.evaluate(() => window.sent), [{ type: 'saveMemo', memo: '消えた' }]);
  await p.fill('#memo', '一瞬消えた'); await p.keyboard.press('Escape'); await show(s); await p.waitForTimeout(900); assert.deepEqual(await p.evaluate(() => window.sent.slice(1)), [{ type: 'closeRecord', memo: '一瞬消えた' }]);
});
