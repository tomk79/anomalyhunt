import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { brokenRun, checkFrame, sampleRuns, unsafeRun } from '../surface-checks.mjs';

const OWNERS = ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Google Chrome for Testing'];
for (const view of ['pc', 'mobile']) test(`${view}: 枠が対象とずれない`, () => checkFrame(new ChromiumSurface(view), OWNERS, 'anomalyhunt-frame-test'));
sampleRuns('pc', 'dev'); sampleRuns('mobile', 'built'); brokenRun('pc'); unsafeRun('pc');
test('pc: ダイアログと新しいタブは失敗として知らせ、次へ持ち越さない', async (t) => {
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<meta charset=utf-8><button onclick="alert(1)">警告</button><a href="/other" target="_blank">別タブ</a>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new ChromiumSurface('pc');
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); });
  await s.launch({ url, area: { x: 0, y: 30, width: 1200, height: 900 } });
  for (const [name, message] of [['警告', /ダイアログ/], ['別タブ', /新しいタブ/]]) {
    await s.open(url); const [f] = await s.find({ any: name }); await s.tap({ x: f.rect.x + 5, y: f.rect.y + 5 }); await new Promise((r) => setTimeout(r, 700));
    await assert.rejects(s.settle(), message); await s.settle(); await s.open(url); await s.tap({ x: f.rect.x + 5, y: f.rect.y + 5 }); await new Promise((r) => setTimeout(r, 700)); await s.clearOwnData(); await s.settle();
  }
  assert.equal(s.context.pages().length, 1);
});
test('pc: パスワード欄を、どの指し方でも見分ける', async (t) => {
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<meta charset=utf-8><label>同意<input type=checkbox><input type=password placeholder="暗証"></label><label data-testid=l>合言葉<input type=password></label><label>名前<input></label>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new ChromiumSurface('pc');
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); }); await s.launch({ url, area: { x: 0, y: 30, width: 1200, height: 900 } }); await s.open(url);
  for (const q of [{ css: '[placeholder="暗証"]' }, { testId: 'l' }, { label: '合言葉' }]) assert.equal((await s.find(q))[0].secret, true, JSON.stringify(q)); assert.equal((await s.find({ label: '名前' }))[0].secret, false);
  assert.equal(await s.shows(['hunter2']), false); const [n] = await s.find({ label: '名前' }); await s.tap({ x: n.rect.x + 5, y: n.rect.y + 5 }); await s.type('hun'); assert.equal(await s.shows(['hunter2']), true, '入力の途中'); await s.type('ter2'); assert.equal(await s.shows(['hunter2']), true);
  await s.clearFocused(); assert.equal(await s.shows(['hunter2']), false); const [p] = await s.find({ label: '合言葉' }); await s.tap({ x: p.rect.x + 5, y: p.rect.y + 5 }); await s.type('hunter2'); assert.equal(await s.shows(['hunter2']), false, 'パスワード欄の中は見えていない');
});
