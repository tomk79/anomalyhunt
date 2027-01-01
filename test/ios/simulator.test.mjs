import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { DEVICE_NAME, IosSimulatorSurface } from '../../dist/surfaces/ios-simulator.js';
import { drive, tempDir } from '../helper.mjs';
import { brokenRun, checkFrame, sampleRuns } from '../surface-checks.mjs';

test('ios: 枠が対象とずれない', () => checkFrame(new IosSimulatorSurface(), ['Device Hub', 'Simulator'], DEVICE_NAME));
sampleRuns('ios', 'dev'); brokenRun('ios');
test('ios: 新しいタブを失敗として知らせ、次へ持ち越さない', async (t) => {
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<meta charset=utf-8><meta name=viewport content="width=device-width"><a href="/other" target="_blank">別タブ</a>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new IosSimulatorSurface();
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); });
  await s.preflight(); await s.launch({ url }); await s.open(url); await new Promise((r) => setTimeout(r, 800)); await s.settle();
  assert.equal(await s.shows(['別 タブ']), true); assert.equal(await s.shows(['hunter2']), false);
  const [f] = await s.find({ any: '別タブ' }); await s.tap({ x: f.rect.x + 10, y: f.rect.y + 10 }); await new Promise((r) => setTimeout(r, 1500));
  await assert.rejects(s.settle(), /新しいタブ/); await assert.rejects(s.find({ any: '別タブ' }), /新しいタブ/); await assert.rejects(s.shows(['x']), /新しいタブ/);
  await s.clearOwnData(); await s.open(url); await s.settle(); assert.equal((await s.find({ any: '別タブ' })).length, 1);
});
test('ios: ダイアログ・iframe・二度押し・線・払う・ファイル・処理の実行を、画面を出さずに確かめる', async (t0) => {
  const pages = { '/': `<meta name=viewport content="width=device-width"><button onclick="setTimeout(()=>say(confirm('消しますか？')+'/'+prompt('名前は？')),50)">消す</button> <button ondblclick="say('二度')">二回</button> <output id=o></output>
    <canvas id=c role=img aria-label="紙" width=300 height=120 style="display:block;touch-action:none;background:#eee"></canvas><div id=s style="background:#cde;padding:12px">払う所</div>
    <label>添付<input id=f type=file onchange="say('選んだ:'+this.files[0].name)"></label><div ondrop="event.preventDefault();say('落ちた:'+event.dataTransfer.files[0].name)" ondragover="event.preventDefault()">落とす所</div>
    <iframe title="編集" src="/in" width=300 height=200></iframe><div style="height:1500px"></div><button onclick="say2('下')">下の</button><output id=o2></output>
    <script>const say=(x)=>{o.textContent=x},say2=(x)=>{o2.textContent=x};window.L=[];for(const n of ['pointerdown','pointermove'])c.addEventListener(n,(e)=>L.push([Math.round(e.offsetX),Math.round(e.offsetY)]));let a;s.addEventListener('pointerdown',(e)=>{a=e.clientX});s.addEventListener('pointerup',(e)=>say(e.clientX<a?'左へ':'右へ'))</script>`,
  '/in': `<button onclick="this.textContent='押した'">中で押す</button><label>メモ<input></label><label>期日<input type=date></label><label>写真<input type=file onchange="q.textContent='中:'+this.files[0].name"></label><div ondragover="event.preventDefault()" ondrop="event.preventDefault();q.textContent='中へ:'+event.dataTransfer.files[0].name">置く所</div><output id=q></output><iframe title="奥" src="/deep" width=200 height=40></iframe>`, '/deep': '<p>いちばん奥</p>' };
  const server = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(`<!doctype html><meta charset=utf-8>${pages[q.url] ?? ''}`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new IosSimulatorSurface(); t0.after(async () => { await s.close(); server.close(); server.closeAllConnections(); });
  const dir = await tempDir(t0); await writeFile(path.join(dir, 'a.txt'), 'x'); await s.preflight(true); await s.launch({ url, headless: true }); await s.open(url);
  const { step, t } = drive(s, { env: { target: 'ios', view: 'ios', services: {}, url }, timeout: 5000, dir });
  await step(async () => { await t.answerDialog(true); await t.answerDialog('太郎'); await t.tap('消す'); await t.seeDialog('消しますか'); await t.seeDialog('名前は'); await t.see('true/太郎'); }); await s.settle();
  await step(async () => { await t.doubleTap('二回'); await t.see('二度'); await t.swipe('払う所', 'left'); await t.see('左へ'); await t.swipe('払う所', 'right'); await t.see('右へ'); await t.draw({ role: 'img', name: '紙' }, [[0.1, 0.1], [0.5, 0.9], [0.9, 0.1]]); });
  const line = await s.evaluate(() => window.L); assert.deepEqual(line[0], [30, 12]); assert.ok(line.some(([x, y]) => Math.abs(x - 150) < 4 && Math.abs(y - 108) < 4), '折れるところを通る'); assert.ok(line.length > 20);
  await step(async () => { await t.seeUrl('/'); await t.seeUrl(url); await assert.rejects(t.seeUrl('/other', { timeout: 300 }), /URL が「\/other」のはずですが/); });
  await step(async () => { await t.attach({ label: '添付' }, 'a.txt'); await t.see('選んだ:a.txt'); await t.dropFiles('落とす所', 'a.txt'); await t.see('落ちた:a.txt'); });
  await s.evaluate(() => { document.addEventListener('paste', (e) => { document.getElementById('o').textContent = `貼った:${e.clipboardData.getData('text')}`; e.preventDefault(); }, { once: true }); }); await step(async () => { await t.paste('りんご'); await t.see('貼った:りんご'); });
  await step(async () => {
    const f = (x) => ({ frame: '編集', ...x }); await t.notSee('中で押す'); await t.tap(f({ role: 'button', name: '中で押す' })); await t.see(f({ text: '押した' })); await t.fill(f({ label: 'メモ' }), 'かき'); await t.type('く'); await t.seeValue(f({ label: 'メモ' }), 'かきく');
    await t.fill(f({ label: '期日' }), '2026-12-28'); await t.seeValue(f({ label: '期日' }), '2026-12-28'); await assert.rejects(t.fill(f({ label: '期日' }), 'あす'), /書き方/); await t.fill(f({ label: 'メモ' }), 'かきく');
    await t.attach(f({ label: '写真' }), 'a.txt'); await t.see(f({ text: '中:a.txt' })); await t.dropFiles(f({ text: '置く所' }), 'a.txt'); await t.see(f({ text: '中へ:a.txt' })); await t.see('貼った:りんご'); // 外側の欄には届いていない
    await t.see({ frame: ['編集', '奥'], text: 'いちばん奥' }); await t.tap('下の'); await t.see('下', { timeout: 3000 });
  });
  await step(() => t.answerDialog(true)); await assert.rejects(s.settle(), /1 個開きませんでした/); await step(() => t.tap('消す')); await new Promise((r) => setTimeout(r, 500)); await assert.rejects(s.settle(), /「消しますか？」.*answerDialog/);
});
test('ios: ダイアログを開いたまま片付けても、次の項目が巻き込まれない', async (t) => {
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><meta charset=utf-8><output id=o></output>'); }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`, s = new IosSimulatorSurface(), pause = (ms) => new Promise((r) => setTimeout(r, ms));
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); }); await s.preflight(true); await s.launch({ url, headless: true }); await s.open(url);
  const ask = () => s.evaluate(() => { setTimeout(() => { document.querySelector('#o').textContent = `${confirm('一')}/${prompt('二')}`; }, 50); });
  await ask(); await pause(600); await assert.rejects(s.settle(), /「一」/); await pause(300); await s.clearOwnData(); await s.open(url);
  // 残っていたものの片付けは、約10秒後に起きる
  for (const end = Date.now() + 13_000; Date.now() < end;) { s.answerDialog(true); s.answerDialog('は'); await ask(); await pause(400); await s.settle(); assert.equal(await s.shows(['true/は']), true); }
});
