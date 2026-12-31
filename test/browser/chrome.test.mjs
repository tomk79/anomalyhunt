import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { brokenRun, checkFrame, checkInPageFrame, sampleRuns, unsafeRun } from '../surface-checks.mjs';

const OWNERS = ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Google Chrome for Testing', 'chrome', 'chromium', 'chromium-browse', 'msedge', 'msedge.exe'];
for (const view of ['pc', 'mobile']) test(`${view}: 枠が対象とずれない`, { skip: process.platform === 'linux' && !process.env.DISPLAY && 'ウィンドウの位置が分からない画面では、枠をページの中に描くので、画面の座標では比べられません' }, () => checkFrame(new ChromiumSurface(view), OWNERS, 'anomalyhunt-frame-test'));
test('pc: ページの中に描く枠が、対象とずれない', { skip: (process.platform !== 'linux' || process.env.DISPLAY || !process.env.SWAYSOCK) && 'XWayland のない sway だけの確かめ方です' }, () => checkInPageFrame(new ChromiumSurface('pc'), 'Chrome', 'anomalyhunt-frame-test'));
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
test('pc: 伏せる値が見えているかを、いろいろな現れ方で見分ける', async (t) => {
  let body = ''; const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<meta charset=utf-8>${body}`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const { port } = server.address(); const url = `http://127.0.0.1:${port}/`; const s = new ChromiumSurface('pc');
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); }); await s.launch({ url, area: { x: 0, y: 30, width: 1200, height: 900 } });
  const shadow = (html) => `<div id=h></div><script>h.attachShadow({mode:'open'}).innerHTML='${html}'</script>`;
  const cases = [
    [true, '<div contenteditable>hun</div>'], [true, '<div contenteditable>x hunter2</div>'], [true, '<p>HUNTER2</p>'], [true, '<p>hun-ter 2</p>'], [true, '<p>ｈｕｎｔｅｒ２</p>'], [true, '<b>hunt</b><i>er2</i>'], [true, '<input value=ter2>'], [true, '<textarea>hunte</textarea>'],
    [true, '<button>hunter2</button>'], [true, '<input type=submit value=hunter2>'], [true, '<select><option>hunter2</select>'], [true, shadow('<button>hunter2</button>')], [true, '<iframe srcdoc="<p>hunter2"></iframe>'], [true, `<iframe src="http://localhost:${port}/"></iframe>`],
    [true, shadow('hunter2')], [true, shadow('hunt<b>er2</b>')], [true, `<x-c></x-c><script>customElements.define('x-c',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'closed'}).innerHTML='<p>x</p>'}})</script>`],
    [true, '<div id=h style="display:contents"></div><script>h.attachShadow({mode:"open"}).innerHTML="hunter2"</script>'], [true, '<div id=h style="width:0;height:0"></div><script>h.attachShadow({mode:"open"}).innerHTML="<b>hunter2</b>"</script>'],
    [true, '<div id=h></div><script>h.attachShadow({mode:"closed"}).innerHTML="hunter2"</script>'], [true, '<x-d><template shadowrootmode=closed>hunter2</template></x-d>'], [false, '<video controls></video><input type=date>'],
    [false, shadow('別の<b>内容</b>')], [false, '<app-root><p>登録のない名前</p></app-root>'],
    [false, '<p>こんにちは</p>'], [false, '<div contenteditable></div>'], [false, '<input type=password value=hunter2>'], [false, '<p hidden>hunter2</p>'], [false, '<iframe srcdoc="<p>別の内容"></iframe>'], [false, '<input type=checkbox value=h checked>'], [false, '<input value=牛乳>'],
  ];
  for (const [want, html] of cases) { body = html; await s.open(url); assert.equal(await s.shows(['hunter2']), want, html); }
  body = '<p>1234 5678</p>'; await s.open(url); assert.equal(await s.shows(['1234-5678']), true); assert.equal(await s.shows(['＊＊']), false);
  body = '<p>値は **!! です</p>'; await s.open(url); assert.equal(await s.shows(['**!!']), true, '記号だけの値'); assert.equal(await s.shows(['##']), false);
  body = '<input value="!!">'; await s.open(url); assert.equal(await s.shows(['!!hunter2']), true, '記号で始まる値の入力途中'); assert.equal(await s.shows(['hunter2']), false);
  // 指を動かしている途中で止めたら、押さない
  body = '<button onclick="document.title=1">押す</button>'; await s.open(url); const [f] = await s.find({ any: '押す' }); const stop = new AbortController(); const p = s.tap({ x: f.rect.x + 5, y: f.rect.y + 5 }, stop.signal); stop.abort();
  await assert.rejects(p, { name: 'StopError' }); await new Promise((r) => setTimeout(r, 200)); assert.equal(await s.tab.title(), '');
});
test('pc: 区画に切り取られて見えないものと、上に重なったものを見分け、見えている場所へドラッグする', async (t) => {
  let body = ''; const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<meta charset=utf-8><style>*{box-sizing:border-box}</style>${body}`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new ChromiumSurface('pc');
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); }); await s.launch({ url, area: { x: 0, y: 30, width: 1200, height: 900 } });
  const box = 'height:100px;width:200px;overflow:auto', far = '<div style="height:300px"></div>', aim = (style = '') => `<div data-testid=x style="height:40px;${style}">先</div>`, lid = '<div style="position:fixed;inset:0;z-index:9">幕</div>';
  for (const [what, html, offscreen] of [
    ['区画の下に隠れている', `<div style="${box}">${far}${aim()}${far}</div>`, true],
    ['Web Components の中の区画に隠れている', `<div id=h>${far}${aim()}</div><script>h.attachShadow({mode:'open'}).innerHTML='<div style="${box}"><slot></slot></div>'</script>`, true],
    ['見えていて、上に幕がある', aim() + lid, false],
    ['区画の中で見えていて、上に幕がある', `<div style="${box}">${aim()}${far}</div>${lid}`, false],
    ['区画が位置の基準ではないので、切り取られない', `<div style="${box}">${aim('position:absolute;top:300px;left:0;width:90px')}</div>${lid}`, false],
    ['区画が位置の基準なので、切り取られる', `<div style="${box};position:relative">${aim('position:absolute;top:300px;left:0;width:90px')}</div>${lid}`, true],
    ['固定した部品は、区画に切り取られない', `<div style="${box};position:relative">${aim('position:fixed;top:300px;left:0;width:90px')}</div>${lid}`, false],
    ['contain で切り取られる', `<div style="height:100px;contain:paint">${far}${aim()}</div>`, true],
    ['clip-path で切り取られる', `<div style="clip-path:inset(0 0 60px 0)">${far}${aim()}</div>`, true],
    ['Web Components の中で見えていて、上に幕がある', `<div id=h></div><script>h.attachShadow({mode:'open'}).innerHTML='${aim()}'</script>${lid}`, false],
    ['画面より縦に長い', '<div data-testid=x style="height:1500px">先</div>', false],
  ]) { body = html; await s.open(url); const f = await s.find({ testId: 'x' }); assert.deepEqual([f.length, f[0].offscreen], [1, offscreen], what); }
  body = `<div style="${box}">${far}${aim()}${far}</div>`; await s.open(url); await s.reveal({ testId: 'x' }); await new Promise((r) => setTimeout(r, 1200)); assert.equal((await s.find({ testId: 'x' }))[0].offscreen, false, 'スクロールすると見える');
});
