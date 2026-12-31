import assert from 'node:assert/strict';
import { access, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { SAMPLE } from '../helper.mjs';
import { openPanel } from './open.mjs';

test('パネルで選んだ行から最後まで動き、速度・再生と一時停止・コマ送りが動き、実行中に別の行へ切り替えられる', async (t) => {
  const { panel, phase, shot, text } = await openPanel(t, []);
  await phase('idle'); await shot('1-idle'); assert.equal(await text('playLabel'), '再生');
  const catalog = [{ id: '1', items: [{ id: '1-1' }, { id: '1-2', manual: true }] }, { id: '2', items: [] }, { id: '3', items: [{ id: '3-1', manual: true }, { id: '3-2' }] }, { id: '4', items: [{ id: '4-1', manual: true }] }];
  assert.deepEqual(await panel.evaluate((c) => ['1', '1-2', '2', '3-1', '4', '4-1'].map((id) => fromHere(c, id)), catalog),
    [['1-1', '3-2'], ['1-2', '3-2'], ['3-2'], ['3-1', '3-2'], ['4-1'], ['4-1']], '押した行から最後まで。後ろの manual と空のカテゴリは飛ばし、すべて manual のカテゴリは、その行を押したときだけ動かす');
  assert.match(await text('conditionList'), /表示: PC 表示/); await panel.click('#openSettings');
  assert.deepEqual(await panel.locator('#opt-view option').allTextContents(), ['PC 表示', 'モバイル表示', ...(process.platform === 'darwin' ? ['iOS シミュレーター'] : [])]);
  await panel.selectOption('#opt-view', 'mobile'); await panel.selectOption('#opt-app', 'built'); await shot('1-settings'); await panel.click('#applySettings'); assert.match(await text('conditionList'), /表示: モバイル表示.*アプリ: ビルド済み/); await panel.click('[data-speed="4"]');
  await panel.click('[data-pick="1-3"]'); await phase('running'); assert.equal(await text('itemId'), '1-3'); assert.equal(await text('progress'), '1 / 4 項目', '選んだ行から最後まで'); assert.equal(await text('playLabel'), '一時停止');
  await panel.click('#play'); await panel.waitForFunction(() => document.body.dataset.mode === 'pause'); assert.equal(await text('playLabel'), '再生', '止めると「再生」に戻る');
  const at = await text('operation'); assert.match(at, /メニューを開く/); assert.match(await text('expect'), /「削除」のある/); await shot('2-paused');
  await new Promise((r) => setTimeout(r, 1500)); assert.equal(await text('operation'), at, '一時停止中は進まない');
  await panel.click('#step'); await panel.waitForFunction(() => document.body.dataset.mode === 'pause', null, { timeout: 20_000 }); assert.equal(await text('operation'), at);
  await panel.click('#step'); await panel.waitForFunction(() => document.body.dataset.mode === 'pause' && document.getElementById('operation').textContent.includes('「削除」を押す'), null, { timeout: 20_000 });
  await panel.click('[data-speed="0.5"]'); assert.equal(await panel.getAttribute('[data-speed="0.5"]', 'aria-pressed'), 'true');
  await panel.click('[data-speed="4"]'); await panel.click('#play'); assert.equal(await text('itemId'), '1-3', '止めたところから続ける');
  await panel.waitForFunction(() => document.getElementById('itemId').textContent === '2-1', null, { timeout: 60_000 }); assert.match(await text('catalog'), /1-3.*○ 済み/);
  await panel.click('[data-pick="3"]'); await panel.waitForFunction(() => document.getElementById('itemId').textContent === '3-1', null, { timeout: 30_000 }); assert.equal(await text('progress'), '1 / 1 項目', '実行中に選ぶと、その行から始め直す');
  await phase('finished'); await shot('3-finished'); assert.equal(await panel.locator('#catalog [aria-current]').count(), 0); assert.ok(await panel.isHidden('#step-info')); assert.ok(await panel.isEnabled('#anomaly')); assert.equal(await text('playLabel'), '再生');
  await panel.click('#play'); await phase('running'); assert.match(await text('progress'), /^1 \/ ([2-9]|\d\d+) 項目$/, '終わった後の「再生」は全件を始める');
});
test('失敗するとパネルに理由を出し、「異変！」から送る前の確認画面まで進む', async (t) => {
  const { panel, phase, shot, text, keys } = await openPanel(t, ['1-1', '--speed', '4'], 'broken.config.mjs');
  await phase('failed'); assert.match(await keys(), /-Alt\+Space\n$/, '失敗で止まっている間は、キーを返す'); assert.match(await text('problem'), /期待した結果になりませんでした/); assert.equal(await text('itemId'), '1-1'); assert.match(await text('expect'), /一覧の先頭/); await shot('4-failed');
  await panel.click('#anomaly'); await panel.waitForSelector('#record:not([hidden])'); await panel.fill('#memo', '追加を押しても増えない'); await shot('5-record');
  assert.ok(await panel.evaluate(() => document.getElementById('shot').naturalWidth > 0), '画面の画像が表示される');
  await panel.click('#toIssue'); await panel.waitForSelector('#draft:not([hidden])');
  assert.equal(await panel.inputValue('#draftTitle'), '[1-1] 追加を押しても増えない'); assert.match(await panel.inputValue('#draftBody'), /一覧の先頭/); assert.match(await text('destination'), /tomk79\/anomalyhunt/);
  await panel.waitForFunction(() => innerWidth > 600); await shot('6-draft');
  await panel.click('[data-cmd="cancelDraft"]'); await panel.waitForSelector('#record:not([hidden])');
  await panel.click('#toAgent'); await panel.waitForSelector('#draft:not([hidden])'); assert.match(await panel.inputValue('#draftBody'), /原因を調べて直してください/); assert.equal(await text('send'), 'この内容をコピーする');
  await panel.click('[data-cmd="cancelDraft"]'); await panel.waitForSelector('#record:not([hidden])');
  const dir = (await text('saved')).split(': ')[1]; t.after(() => rm(path.join(SAMPLE, dir), { recursive: true, force: true }));
  assert.deepEqual((await readdir(path.join(SAMPLE, dir))).sort(), ['record.json', 'report.md', 'screenshot.png']); assert.equal(JSON.parse(await readFile(path.join(SAMPLE, dir, 'record.json'), 'utf8')).memo, '追加を押しても増えない');
  const memo = async () => JSON.parse(await readFile(path.join(SAMPLE, dir, 'record.json'), 'utf8')).memo;
  await panel.fill('#memo', '押さなくても残る'); for (let i = 0; i < 50 && await memo() !== '押さなくても残る'; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(await memo(), '押さなくても残る', '打つ手が止まれば、開いたままでも保存する');
  await panel.fill('#memo', '閉じる前の書きかけ'); await panel.press('#memo', 'Escape'); await panel.waitForSelector('#record', { state: 'hidden' }); assert.equal(await memo(), '閉じる前の書きかけ', 'Esc で閉じても、書きかけのメモを残す');
  await panel.click('[data-cmd="next"]'); await phase('finished');
});
test('記録の一覧から、開き直してメモを直し、確認してから削除できる', async (t) => {
  const { panel, phase, shot, text } = await openPanel(t, ['1-1', '--speed', '4'], 'broken.config.mjs'); await phase('failed');
  await panel.click('#anomaly'); await panel.waitForSelector('#record:not([hidden])'); const dir = (await text('saved')).split(': ')[1]; t.after(() => rm(path.join(SAMPLE, dir), { recursive: true, force: true }));
  await panel.fill('#memo', '一覧が一瞬消える'); await panel.click('[data-close]'); await panel.waitForSelector('#record', { state: 'hidden' });
  const row = `[data-record="${path.basename(dir)}"]`; await panel.click('#openRecords'); await panel.waitForSelector(row); assert.match(await panel.textContent(row), /1-1.*一覧が一瞬消える/); await shot('8-records');
  assert.ok(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '横にはみ出さない');
  await panel.click(`${row} .open`); await panel.waitForSelector('#record:not([hidden])'); assert.equal(await panel.inputValue('#memo'), '一覧が一瞬消える'); assert.ok(await panel.isHidden('#records')); await shot('9-reopened');
  await panel.fill('#memo', '書きかけ'); await panel.click('#openMenu'); await panel.click('#removeRecord'); await panel.waitForSelector('#removing:not([hidden])'); assert.equal(await panel.evaluate(() => document.activeElement.id), 'cancelRemove'); await shot('10-removing');
  await panel.click('#cancelRemove'); await panel.waitForSelector('#record:not([hidden])'); assert.equal(await panel.inputValue('#memo'), '書きかけ', 'やめたら、書きかけのメモが残る');
  await panel.click('[data-close]'); await panel.waitForFunction((r) => document.querySelector(r)?.textContent.includes('書きかけ'), row); await access(path.join(SAMPLE, dir));
  await panel.click(`${row} button:last-child`); assert.ok(await panel.isHidden('#removingOthers')); await panel.dblclick('#remove'); await panel.waitForSelector(row, { state: 'detached' }); assert.equal(await text('notice'), '記録を削除しました', '二度押しても、失敗に見せない'); await assert.rejects(access(path.join(SAMPLE, dir)));
  await panel.click('[data-cmd="closeRecords"]'); await panel.waitForSelector('#sheet', { state: 'hidden' });
});
test('接続先を確認できないときは、パネルに理由を出して中止する', async (t) => {
  const { phase, shot, text } = await openPanel(t, ['all'], 'unsafe.config.mjs');
  await phase('aborted'); assert.match(await text('problem'), /何も消さずに中止/); await shot('7-aborted'); await assert.rejects(access(path.join(SAMPLE, 'data')));
});
test('人に操作を頼むステップを目立たせ、できたら進む。個別に実行する項目は、全件に含めない', async (t) => {
  const { panel, phase, shot, text } = await openPanel(t, ['--speed', '4'], '../test/ui/by-hand/anomalyhunt.config.mjs');
  assert.match(await panel.textContent('[data-pick="1-2"]'), /個別に実行/); await panel.click('#play'); await phase('running'); assert.ok(await panel.isHidden('#byHand')); assert.equal(await text('progress'), '1 / 1 項目'); await phase('finished');
  await panel.click('[data-pick="1"]'); await phase('running'); assert.equal(await text('progress'), '1 / 1 項目', '後に続く manual は飛ばす'); await phase('finished');
  await panel.click('[data-pick="1-2"]'); await panel.waitForSelector('#byHand:not([hidden])'); assert.equal(await text('phase'), 'あなたの操作を待っています'); assert.equal(await text('opTitle'), 'お願いする操作'); assert.equal(await text('operation'), '画面を指で触る'); await shot('11-by-hand');
  await phase('finished'); assert.ok(await panel.isHidden('#byHand')); assert.match(await text('catalog'), /1-2.*○ 済み/);
});
test('終わる前にパネルを閉じても、エラーを出さずに片付けて終わる', async (t) => {
  for (const at of ['preparing', 'running']) {
    const { panel, phase, exited, errors, keys } = await openPanel(t, ['1']); await phase(at); if (at === 'running') await panel.waitForFunction(() => document.getElementById('operation').textContent);
    await panel.close(); assert.equal(await exited, 0, at); assert.equal(await errors(), '', at); assert.equal(await keys(), '+Alt+Space\n-*\n', `${at}: 準備中から使え、閉じるときに解く`);
  }
});
test('メモを打ってすぐ、パネルを閉じても、コマンドを止めても、最後まで保存する', async (t) => {
  for (const how of ['close', 'SIGTERM']) {
    const { panel, phase, exited, errors, text, kill } = await openPanel(t, ['1-1', '--speed', '4'], 'broken.config.mjs'); await phase('failed'); await panel.click('#anomaly'); await panel.waitForSelector('#record:not([hidden])');
    const dir = (await text('saved')).split(': ')[1]; t.after(() => rm(path.join(SAMPLE, dir), { recursive: true, force: true }));
    await panel.evaluate((title) => { const memo = document.getElementById('memo'); memo.value = '閉じる直前'; memo.dispatchEvent(new Event('input')); document.title = title; }, `test:${how}`); if (how !== 'close') kill(how);
    assert.equal(await exited, 0, how); assert.equal(await errors(), '', how); assert.equal(JSON.parse(await readFile(path.join(SAMPLE, dir, 'record.json'), 'utf8')).memo, '閉じる直前', how);
  }
});
test('一時停止のキーは、実行中だけ登録し、記録などを開いている間は、ほかのアプリに返す', async (t) => {
  const { panel, phase, shot, keys, pressKey } = await openPanel(t, ['--speed', '0.5']); await phase('idle'); assert.equal(await keys(), ''); assert.ok(await panel.isHidden('#playKey'));
  const mode = (m) => panel.waitForFunction((x) => document.body.dataset.mode === x, m);
  await panel.click('#play'); await phase('running'); assert.equal(await keys(), '+Alt+Space\n'); await shot('12-key'); assert.equal(await panel.textContent('#playKey'), process.platform === 'darwin' ? '⌥Space' : 'Ctrl+Alt+Space');
  await pressKey(); await mode('pause'); await pressKey(); await mode('run');
  await panel.click('#openSettings'); await pressKey(); await new Promise((r) => setTimeout(r, 300)); assert.equal(await panel.evaluate(() => document.body.dataset.mode), 'run', '条件を変えている間は効かない'); await panel.click('#cancelSettings');
  await panel.click('#openRecords'); await panel.waitForSelector('#records:not([hidden])'); assert.equal(await keys(), '+Alt+Space\n-Alt+Space\n');
  await panel.click('[data-cmd="closeRecords"]'); await panel.waitForSelector('#sheet', { state: 'hidden' }); assert.equal(await keys(), '+Alt+Space\n-Alt+Space\n+Alt+Space\n'); await pressKey(); await mode('run');
  const last = async () => (await keys()).trimEnd().split('\n').at(-1); await panel.click('#anomaly'); await panel.waitForSelector('#record:not([hidden])'); const dir = (await panel.textContent('#saved')).split(': ')[1]; t.after(() => rm(path.join(SAMPLE, dir), { recursive: true, force: true })); assert.equal(await last(), '-Alt+Space', 'メモを書く間は返す');
  await panel.click('[data-close]'); await panel.waitForSelector('#sheet', { state: 'hidden' }); assert.equal(await last(), '+Alt+Space'); await pressKey(); await mode('run');
  await panel.click('[data-speed="4"]'); await panel.click('[data-pick="3"]'); await panel.waitForFunction(() => document.getElementById('itemId').textContent === '3-1'); await phase('finished'); assert.match(await keys(), /-Alt\+Space\n$/); assert.ok(await panel.isHidden('#playKey'));
});
test('一時停止のキーを登録できなくても、知らせて、そのまま進む', async (t) => {
  const { panel, phase, shot } = await openPanel(t, ['1-1', '--speed', '0.5'], undefined, { ANOMALYHUNT_TEST_KEY: 'taken' }); await phase('running');
  assert.equal(await panel.textContent('#playKey'), '⌥Space 使用不可'); assert.match(await panel.getAttribute('#play', 'title'), /登録できませんでした/); await shot('13-key-taken'); await panel.click('[data-speed="4"]'); await phase('finished');
});
