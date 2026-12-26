import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { item } from '../../dist/index.js';
import { FakeSurface, fine, session, tempDir, wait } from '../helper.mjs';

test('「異変！」で記録し、確認画面で見た内容だけを送る', async (t) => {
  const bin = await tempDir(t); const gh = path.join(bin, 'fake-gh');
  await writeFile(gh, `#!/bin/sh\nprintf '%s\\n' "$@" > "${bin}/args"\ncat > "${bin}/body"\necho https://example.invalid/1\n`); await chmod(gh, 0o755);
  let copied; const { s, ui, dir } = await session(t, [fine], { config: { issue: { repo: 'o/r', labels: ['ui-bug'] } }, deps: { gh, copy: async (x) => { copied = x; } }, port: 4894 });
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 2); await s.handle({ type: 'anomaly' });
  assert.equal(ui.last.mode, 'pause'); const { record } = ui.last;
  await s.handle({ type: 'send', title: 'x', body: 'x' }); assert.match(ui.last.notice, /確認画面/); await assert.rejects(readFile(path.join(bin, 'args')));
  await s.handle({ type: 'draft', kind: 'issue', memo: '一覧がちらつく' });
  const saved = JSON.parse(await readFile(path.join(dir, record.dir, 'record.json'), 'utf8'));
  assert.equal(saved.itemId, '1-2'); assert.equal(saved.operation, '入れる'); assert.equal(saved.expect, '入る'); assert.equal(saved.memo, '一覧がちらつく'); assert.equal(await readFile(path.join(dir, saved.screenshot), 'utf8'), 'png');
  const { draft } = ui.last; assert.equal(draft.title, '[1-2] 一覧がちらつく'); assert.ok(draft.notes.some((n) => n.includes('ui-bug')), 'ラベルも確認画面に出す'); assert.ok(!draft.body.includes(dir), '手元の絶対パスを含めない'); await assert.rejects(readFile(path.join(bin, 'args')), '確認画面の時点では送らない');
  await s.handle({ type: 'send', title: '直した件名', body: '直した本文' });
  assert.deepEqual((await readFile(path.join(bin, 'args'), 'utf8')).trim().split('\n'), ['issue', 'create', '--repo', 'o/r', '--title', '直した件名', '--body-file', '-', '--label', 'ui-bug']);
  assert.equal(await readFile(path.join(bin, 'body'), 'utf8'), '直した本文'); assert.match(ui.last.notice, /登録しました/);
  await s.handle({ type: 'draft', kind: 'agent', memo: 'm' }); await s.handle({ type: 'send', title: '', body: '依頼' }); assert.equal(copied, '依頼');
});
test('伏せるべき値を、パネルにも記録にも出さない', async (t) => {
  const surface = new FakeSurface(); surface.elements.欄.secret = true; surface.elements.名前 = { value: '' };
  const it = item('1-1', '入る', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2'); await c.fill('名前', 'hunter3', { secret: true }); await c.seeValue('欄', 'hunter4'); }); });
  const { s, ui } = await session(t, [it], { surface, port: 4893 }); await s.handle({ type: 'start', selectors: ['all'] }); await ui.until((x) => x.phase === 'failed');
  await s.handle({ type: 'anomaly' }); await s.handle({ type: 'draft', kind: 'agent', memo: '' }); assert.ok(!/hunter/.test(JSON.stringify(ui.states))); assert.match(ui.last.current.detail, /伏せて/);
});
test('伏せた値は、後の失敗の理由にも出ない', async (t) => {
  const surface = new FakeSurface(); surface.type = async (c) => { surface.elements.欄.value += `${c}x`; };
  const bad = (id, f) => item(id, 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); await f(c); }); });
  const { s, ui } = await session(t, [bad('1-1', (c) => c.seeValue('欄', 'hunter2')), bad('1-2', (c) => c.see('hunter2')), bad('1-3', (c) => c.check('hunter2 が届く', () => { throw new Error('hunter2'); }))], { surface, port: 4892 });
  for (const id of ['1-1', '1-2', '1-3']) { await s.handle({ type: 'start', selectors: [id] }); await ui.until((x) => x.phase === 'failed' && x.current.id === id); await s.handle({ type: 'anomaly' }); await s.handle({ type: 'draft', kind: 'agent', memo: '' }); }
  assert.ok(!/hunter|hxux/.test(JSON.stringify(ui.states))); assert.match(ui.last.problem.message, /伏せた値/);
});
test('ラベルなど、入力欄と確かめられないものへの入力は伏せる', async (t) => {
  const surface = new FakeSurface(); surface.elements.見出し = {};
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', () => c.fill('見出し', 'hunter2')); })], { surface, port: 4891 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'finished'); assert.ok(!/hunter/.test(JSON.stringify(ui.states)));
});
test('記録を閉じるとメモが残り、画面は閉じたままになる', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4888 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  await s.handle({ type: 'anomaly' }); const { record } = ui.last; void s.handle({ type: 'saveMemo', memo: 'a' }); await s.handle({ type: 'closeRecord', memo: 'b' });
  assert.equal(ui.last.record, undefined); assert.equal(JSON.parse(await readFile(path.join(dir, record.dir, 'record.json'), 'utf8')).memo, 'b');
});
test('エージェントのコマンドには、確認した依頼文だけが渡る', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { config: { agent: { command: 'cat > got.txt' } }, port: 4886 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  await s.handle({ type: 'anomaly' }); await s.handle({ type: 'draft', kind: 'agent', memo: 'm' }); await assert.rejects(readFile(path.join(dir, 'got.txt')));
  await s.handle({ type: 'send', title: '', body: '直した依頼' }); await new Promise((r) => setTimeout(r, 500)); assert.equal(await readFile(path.join(dir, 'got.txt'), 'utf8'), '直した依頼');
});
test('後から現れたパスワード欄と、ダイアログの文言からも、値を伏せる', async (t) => {
  const surface = new FakeSurface(); delete surface.elements.欄; setTimeout(() => { surface.elements.欄 = { value: '', secret: true }; }, 900);
  surface.settle = async () => { throw new Error('ダイアログ「hunter2 で登録しました」が開きました'); };
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', () => c.fill('欄', 'hunter2')); })], { surface, config: { timeout: 3000 }, port: 4885 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); assert.ok(!/hunter/.test(JSON.stringify(ui.states))); assert.match(ui.last.problem.message, /伏せた値/);
});
test('普通の欄がパスワード欄に変わっても、文字列の例外でも、値を伏せる', async (t) => {
  const surface = new FakeSurface(); surface.onTap = () => { surface.elements.欄.secret = true; };
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2'); throw 'hunter2 は使えません'; }); })], { surface, port: 4884 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); assert.ok(!/hunter/.test(JSON.stringify(ui.states))); assert.match(ui.last.problem.message, /使えません/);
  await s.handle({ type: 'anomaly' }); assert.deepEqual(ui.last.record.recentOperations, ['「欄」に入力する（値は伏せています）']);
});
test('押すとパスワード欄が普通の欄に変わっても、値を伏せる', async (t) => {
  const surface = new FakeSurface(); surface.elements.欄.secret = true; surface.onTap = () => { surface.elements.欄.secret = false; };
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2'); await c.seeValue('欄', 'ちがう'); }); })], { surface, port: 4883 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); assert.ok(!/hunter/.test(JSON.stringify(ui.states)));
});
test('伏せる値が画面に見えているときは、画像を残さない', async (t) => {
  const surface = new FakeSurface(); const it = item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); await c.see('変化'); }); });
  const { s, ui } = await session(t, [it], { surface, port: 4880 });
  for (const visible of ['hunter2', '']) { surface.visible = visible; await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); assert.equal(ui.last.record.screenshot === null, !!visible); if (visible) assert.match(ui.last.record.noScreenshot, /伏せる値/); }
  surface.visible = ''; surface.shows = async () => { throw new Error('確かめられない'); }; await s.handle({ type: 'closeRecord', memo: '' }); await s.handle({ type: 'anomaly' }); assert.equal(ui.last.record.screenshot, null);
});
test('次の項目の準備中でも、前の画面に残る伏せた値を、画像に残さない', async (t) => {
  const surface = new FakeSurface(); surface.elements.変化 = {}; let resets = 0, release; const clear = surface.clearOwnData.bind(surface);
  surface.clearOwnData = async () => { if (++resets === 2) await new Promise((r) => { release = r; }); surface.visible = ''; await clear(); };
  const login = item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); surface.visible = 'hunter2'; }); });
  const { s, ui } = await session(t, [login, fine], { surface, port: 4875 }); await s.handle({ type: 'start', selectors: ['all'] }); while (!release) await wait(20);
  assert.equal(ui.last.current.id, '1-2'); await s.handle({ type: 'anomaly' }); assert.equal(ui.last.record.screenshot, null); assert.match(ui.last.record.noScreenshot, /伏せる値/);
  await s.handle({ type: 'closeRecord', memo: '' }); release(); await s.handle({ type: 'resume' }); await ui.until((x) => x.phase === 'running' && x.current.id === '1-2'); await s.handle({ type: 'anomaly' }); assert.ok(ui.last.record.screenshot, '前の画面が消えた後は、撮れる');
});
test('await を付け忘れた操作の例外からも、値を伏せる', async (t) => {
  let caught; const it = item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); const lost = c.check('値は hunter2', () => false); await lost.catch((e) => { caught = e; }); }); });
  const { s, ui } = await session(t, [it], { port: 4871 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'finished');
  assert.ok(caught); assert.ok(!/hunter/.test(caught.message), caught.message); assert.match(caught.message, /伏せた値/);
});
