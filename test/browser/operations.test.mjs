import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { drive, tempDir } from '../helper.mjs';

/** 本文を差し替えられるサーバーと、本物の Chrome。画面を出さずに確かめる */
async function chrome(t, pages, { view = 'pc', headless = true, arrange, timeout = 2500, dir } = {}) {
  const server = createServer((q, r) => { const p = pages[q.url]; r.writeHead(p === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }); r.end(p === undefined ? 'なし' : `<!doctype html><meta charset=utf-8>${p}`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new ChromiumSurface(view);
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); });
  await s.launch({ url, area: { x: 0, y: 30, width: 1100, height: 850 }, headless }); await s.arrange(arrange); await s.open(url);
  const d = drive(s, { env: { target: 'x', view, services: {}, url }, timeout, dir }); return { s, url, server, js: (f, a) => s.evaluate(f, a), ...d };
}
test('重ねる・右クリック・ダブルクリック・途中への入力・線・払う', async (t0) => {
  const { step, t, js } = await chrome(t0, { '/': `<style>#m{display:none}#m{position:fixed;right:0;top:0}#h:hover+#m{display:block}body{margin:8px}</style>
    <button id=h>触る</button><p id=m>重ねると出る</p><div id=r style="padding:20px">右<ul id=u hidden><li>消す</li></ul></div><button ondblclick="o.textContent='二度'">二回</button><output id=o></output>
    <label>名前<input id=i value="あう"></label><canvas aria-label="紙" role=img width=300 height=200 style="display:block"></canvas>
    <script>r.oncontextmenu=(e)=>{e.preventDefault();u.hidden=false};window.L=[];const c=document.querySelector('canvas');c.onpointerdown=c.onpointermove=(e)=>{if(e.buttons)L.push([Math.round(e.offsetX),Math.round(e.offsetY)])};c.onpointerup=()=>L.push('up')</script>` });
  await step(async () => {
    await t.notSee('重ねると出る'); await t.hover('触る'); await t.see('重ねると出る'); await t.rightClick('右'); await t.see('消す'); await t.doubleTap('二回'); await t.see('二度');
    await t.tap({ label: '名前' }); await t.key('Home'); await t.key('ArrowRight'); await t.type('い'); await t.seeValue({ label: '名前' }, 'あいう');
    await t.draw({ role: 'img', name: '紙' }, [[0.1, 0.1], [0.5, 0.9], [0.9, 0.1]]);
  });
  const line = await js(() => window.L); assert.equal(line.at(-1), 'up'); assert.deepEqual(line[0], [30, 20]); assert.ok(line.some(([x, y]) => Math.abs(x - 150) < 3 && Math.abs(y - 180) < 3), '折れるところを通る'); assert.ok(line.length > 20);
});
test('iframe の中を、題名や URL で指して操作し、確かめる', async (t0) => {
  const inner = '<button onclick="document.title=1;this.textContent=\'押した\'">押す</button><label>メモ<input></label><select aria-label="色"><option>赤<option>青</select><div style="height:900px"></div><button onclick="this.textContent=\'下も押した\'">下</button>';
  const { step, t } = await chrome(t0, { '/': `<button>外</button><button>押す</button><div style="height:300px"></div><iframe title="編集" src="/in" width=400 height=200 style="border:5px solid;padding:7px"></iframe><iframe name="二重" src="/deep" width=400 height=200></iframe>`, '/in': inner, '/deep': '<iframe src="/in?x" width=300 height=150></iframe>', '/in?x': inner });
  await step(async () => {
    const f = (x) => ({ frame: '編集', ...x }); await t.see(f({ name: '押す', role: 'button' })); await t.notSee(f({ text: '外' })); await t.seeCount({ role: 'button', name: '押す' }, 1);
    await t.tap(f({ role: 'button', name: '押す' })); await t.see(f({ text: '押した' })); await t.see({ role: 'button', name: '押す' }); await t.fill(f({ label: 'メモ' }), 'かき'); await t.type('く'); await t.seeValue(f({ label: 'メモ' }), 'かきく'); await t.select(f({ label: '色' }), '青'); await t.seeValue(f({ label: '色' }), '青');
    await t.tap(f({ name: '下', role: 'button' })); await t.see(f({ text: '下も押した' })); await t.tap({ frame: ['二重', '/in?x'], role: 'button', name: '押す' }); await t.see({ frame: ['二重', '/in?x'], text: '押した' });
  });
  await assert.rejects(step(() => t.see({ frame: '編集', text: 'ない' }, { timeout: 200 })), /「編集」の枠の中の「ない」という文字が見えません/); await assert.rejects(step(() => t.see({ frame: 'ない枠', text: '押す' }, { timeout: 200 })), /見えません/); await assert.rejects(step(() => t.see({ frame: '/in', text: '押す' }, { timeout: 300 })), /見えません|2 個/);
});
test('全体の一致・画面の中・有効と無効', async (t0) => {
  const { step, t } = await chrome(t0, { '/': '<h1>保存する</h1><p>保存</p><button>保存して閉じる</button><button disabled>送る</button><label>名前（かな）<input></label><div style="height:2000px"></div><p>いちばん下</p>' });
  await step(async () => { await t.seeCount({ text: '保存', exact: true }, 1); await t.see({ role: 'button', name: '保存' }); await t.notSee({ role: 'button', name: '保存', exact: true }); await t.notSee({ label: '名前', exact: true }); await t.see({ label: '名前（かな）', exact: true }); await t.seeDisabled({ role: 'button', name: '送る' }); await t.seeEnabled({ role: 'button', name: '保存して' }); await t.seeInView('いちばん下', { timeout: 1 }).then(() => assert.fail('まだ下にある'), () => {}); await t.scrollTo('いちばん下'); await t.seeInView('いちばん下'); });
});
test('ダイアログへの答えを先に決め、文言を確かめる。使わなかった答えは失敗にする', async (t0) => {
  const { step, t, s } = await chrome(t0, { '/': `<button onclick="o.textContent=confirm('消しますか？')+'/'+prompt('名前は？')">消す</button><button onclick="alert('知らせ')">知らせる</button><output id=o></output>` });
  await step(async () => { await t.answerDialog(true); await t.answerDialog('太郎'); await t.tap('消す'); await t.seeDialog('消しますか？'); await t.seeDialog('名前は'); await t.see('true/太郎'); await t.answerDialog(false); await t.answerDialog(false); await t.tap('消す'); await t.see('false/null'); }); await s.settle();
  await step(() => t.answerDialog(true)); await assert.rejects(s.settle(), /1 個開きませんでした/); await step(() => t.tap('知らせる')); await new Promise((r) => setTimeout(r, 300)); await assert.rejects(s.settle(), /「知らせ」.*t\.answerDialog/);
});
test('ページを開く前の処理・通信の差し替え・大きさ・時刻・配色を項目ごとに決め、次へ持ち越さない', async (t0) => {
  const show = `<output id=o></output><script>const w=[innerWidth,innerHeight,Intl.DateTimeFormat().resolvedOptions().timeZone,matchMedia('(prefers-color-scheme: dark)').matches,window.seed??'なし'].join();const go=async()=>{const g=(u,o)=>fetch(u,o).then(async(r)=>r.status+await r.text(),()=>'遮断');o.textContent=[w,await g('/a'),await g('https://example.invalid/b'),await g('/c',{method:'POST',body:'x'}),await g('/d')].join(' ')};go()</script><button onclick="go()">もう一度</button>`;
  const options = { viewport: { width: 420, height: 500 }, timezone: 'America/New_York', colorScheme: 'dark', init: () => { window.seed = '先に'; }, routes: [{ url: '**/a', answer: { json: { n: 1 } } }, { url: /example\.invalid/, answer: { status: 201, body: 'にせ' } }, { url: '**/c', answer: (q) => ({ status: 202, body: `${q.method}${q.body}` }) }, { url: '**/d', answer: 'abort' }, { url: '**/*', answer: 'pass' }] };
  const { step, t, s, url } = await chrome(t0, { '/': show, '/a': '本物' }, { arrange: options });
  await step(async () => { await t.see('420,500,America/New_York,true,先に 200{"n":1} 201にせ 202POSTx 遮断'); await t.route('**/a', { body: '後から' }); await t.tap('もう一度'); await t.see('200後から'); await t.reload(); await t.see('先に 200後から'); await t.route('**/a', 'pass'); await t.tap('もう一度'); await t.see('200<!doctype html><meta charset=utf-8>本物'); });
  const before = await s.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone); assert.equal(before, 'America/New_York'); await s.clearOwnData(); await s.arrange(); await s.open(url); await step(async () => { await t.see('なし 200'); await t.see('本物'); await t.notSee('America/New_York'); await t.notSee('420,500'); });
  await assert.rejects(s.arrange({ timezone: 'どこか' }), /使えません/); await s.arrange();
  const broken = await chrome(t0, { '/': show }, { arrange: { routes: [{ url: '**/a', answer: () => { throw new Error('だめ'); } }] } }); await new Promise((r) => setTimeout(r, 500)); await assert.rejects(broken.s.settle(), /通信の差し替えでつまずきました.*だめ/);
});
test('遅れてつまずいた応答に、その項目の終わりで気づき、次の項目には持ち越さない', async (t0) => {
  const later = (ms) => () => new Promise((_r, ng) => setTimeout(() => ng(new Error('だめ https://a.test/x?key=1')), ms)); const go = (ms) => chrome(t0, { '/': `<script>fetch('/a?token=abc').catch(()=>{})</script>` }, { arrange: { routes: [{ url: '**/a?*', answer: later(ms) }] } }).then(async (x) => { while (!x.s.answering.size) await new Promise((r) => setTimeout(r, 20)); return x; });
  const near = await go(700); await assert.rejects(near.s.settle(), (e) => /つまずきました（http:\/\/127\.0\.0\.1:\d+\/a）.*だめ https:\/\/a\.test\/x$/.test(e.message));
  const far = await go(2500); await far.s.settle(); await far.s.clearOwnData(); await far.s.arrange(); await far.s.open(far.url); await new Promise((r) => setTimeout(r, 2500)); await far.s.settle(); assert.equal((await far.s.find({ any: 'x' })).length, 0);
});
test('ファイルを選ぶ・落とす・貼り付ける', async (t0) => {
  const dir = await tempDir(t0); await writeFile(path.join(dir, 'a.txt'), 'なかみ'); await writeFile(path.join(dir, 'b.png'), 'png');
  const { step, t } = await chrome(t0, { '/': `<input type=file aria-label="写真"><button onclick="m.click()">まとめて</button><input id=m type=file multiple hidden><div id=d style="padding:30px;border:1px solid">ここへ</div><label>本文<textarea id=x></textarea></label><output id=o></output>
    <script>const say=async(k,fs)=>o.textContent=k+':'+(await Promise.all([...fs].map(async f=>f.name+'='+f.type+'='+await f.text()))).join('|');document.querySelector('[aria-label=写真]').onchange=e=>say('選',e.target.files);m.onchange=e=>say('複',e.target.files);d.ondragover=e=>e.preventDefault();d.ondrop=e=>{e.preventDefault();say('落',e.dataTransfer.files)};x.onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();say('貼',e.clipboardData.files)}}</script>` }, { dir });
  await step(async () => {
    await t.attach({ label: '写真' }, 'a.txt'); await t.see('選:a.txt=text/plain=なかみ'); await t.attach('まとめて', ['a.txt', 'b.png']); await t.see('複:a.txt=text/plain=なかみ|b.png=image/png=png'); await t.dropFiles('ここへ', ['b.png', 'a.txt']); await t.see('落:b.png');
    await t.tap({ label: '本文' }); await t.type('前'); await t.paste('貼った\n2行目'); await t.seeValue({ label: '本文' }, '前貼った\n2行目'); await t.paste({ files: 'b.png' }); await t.see('貼:b.png=image/png=png');
  });
  await assert.rejects(step(() => t.attach({ label: '写真' }, ['a.txt', 'b.png'])), /1つだけ/); await assert.rejects(step(() => t.attach('ここへ', 'a.txt')), /開きませんでした/);
});
test('モバイル表示では指で払い、二度押しし、線を描く。重ねる操作は断る', async (t0) => {
  const { step, t, js } = await chrome(t0, { '/': `<meta name=viewport content="width=device-width"><div id=d style="touch-action:none;height:200px;background:#eee">面</div><script>window.L=[];for(const k of ['touchstart','touchmove','touchend','dblclick'])d.addEventListener(k,e=>L.push([k,Math.round(e.touches?.[0]?.clientX??-1)]))</script>` }, { view: 'mobile' });
  await step(async () => { await t.swipe('面', 'left'); await t.draw('面', [[0.2, 0.2], [0.8, 0.8]]); }); const l = await js(() => window.L); assert.equal(l[0][0], 'touchstart'); const end = l.findIndex(([k]) => k === 'touchend'); assert.ok(l[end - 1][1] < l[0][1] - 180, JSON.stringify(l.slice(0, 14))); assert.equal(l.filter(([k]) => k === 'touchend').length, 2);
  await assert.rejects(step(() => t.hover('面')), /skipOn/); await assert.rejects(step(() => t.rightClick('面')), /longPress/); await step(() => t.doubleTap('面'));
});
test('ウィンドウの大きさと位置を変え、次の項目では元に戻る', async (t0) => {
  const { step, t, s, js } = await chrome(t0, { '/': '<p>窓</p>' }, { headless: false });
  // 並べて表示する画面では、開いた直後に、管理役の決めた大きさに変わる
  const size = () => js(() => [innerWidth, innerHeight]), pause = () => new Promise((r) => setTimeout(r, 200)); let first; for (let same = 0; same < 4;) { const now = await size(); same = String(now) === String(first) ? same + 1 : 0; first = now; await pause(); }
  await step(async () => { await t.setWindow({ width: 360, height: 500 }); await t.seeWindow({ width: 360, height: 500 }); await t.check('ページにも伝わる', () => js(() => innerWidth === 360)); await t.setWindow({ x: 60, y: 90 }); await t.seeWindow({ x: 60, y: 90, width: 360 }); });
  await assert.rejects(step(() => t.seeWindow({ width: 999 }, { timeout: 200 })), /幅 999 のはずですが、幅 360 です/); await s.arrange(); for (let i = 0; i < 15 && String(await size()) !== String(first); i++) await pause(); assert.deepEqual(await size(), first);
});
