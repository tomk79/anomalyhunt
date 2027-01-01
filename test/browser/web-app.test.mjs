import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { browserStorage, category, item } from '../../dist/index.js';
import { destination } from '../../dist/core/targets.js';
import { openChrome, pause, serve } from '../browser-helper.mjs';
import { fakeUi, freePort, makeSession, results, tempDir } from '../helper.mjs';

const status = (code, body = 'x') => (_q, r) => { r.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }); r.end(body); };
const to = (location) => (_q, r) => { r.writeHead(302, { location }); r.end(); };

for (const headless of [true, false]) test(`起動の引数で、リダイレクト先のホスト名を手元へ向け、ほかへの通信を止める（${headless ? '画面を出さない' : '画面を出す'}）`, async (t0) => {
  const b = await serve(t0, { '/': '<h1>代役のページ</h1>' });
  const a = await serve(t0, { '/': '<a href="/go">代役へ</a>', '/go': to(`http://partner.example.test:${b.port}/`), '/out': to(`http://other.example.test:${b.port}/`) });
  const { s, step, t } = await openChrome(t0, a.url, { headless, args: ['--host-resolver-rules=MAP partner.example.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--disable-features=MyFeature', '--enable-features=OtherFeature'] });
  await step(async () => { await t.tap('代役へ'); await t.see({ role: 'heading', name: '代役のページ' }); await t.seeUrl(`http://partner.example.test:${b.port}/`); });
  await assert.rejects(s.open(`${a.url}out`), /ERR_NAME_NOT_RESOLVED/); await pause(300);
  // Chrome は、同じ引数の後ろの1つしか使わない。Playwright が既定で止めている機能と、こちらと利用者の分が、そこにそろっているか
  if (process.platform !== 'win32') {
    const all = execFileSync('ps', ['-axww', '-o', 'command'], { maxBuffer: 1 << 26 }).toString().split('\n').find((l) => l.includes('MyFeature') && !l.includes('--type=') && l.includes('--disable-save-password-bubble')); assert.ok(all);
    const last = (name) => all.match(new RegExp(`--${name}=\\S+`, 'g')).at(-1); for (const f of ['HttpsUpgrades', 'Translate', 'MyFeature']) assert.ok(last('disable-features').includes(f), f); assert.match(last('enable-features'), /CDPScreenshotNewSurface.*OtherFeature/); assert.ok(!/--enable-automation/.test(all));
  }
});
test('instances で開いた2つ目の Chrome にも、同じ起動の引数が効く', async (t0) => {
  let s; t0.after(() => s?.close()); const port = await freePort(), url = `http://127.0.0.1:${port}/`, b = await serve(t0, { '/': '<h1>代役のページ</h1>' });
  const config = { name: 'x', timeout: 5000, storage: browserStorage({ reason: 'x' }), app: { dev: { command: `node -e "require('http').createServer((q,r)=>{r.setHeader('content-type','text/html');r.end('<h1>app</h1>')}).listen(${port},'127.0.0.1')"`, url } },
    targets: { web: { kind: 'chrome', app: 'dev', chromeArgs: ['--host-resolver-rules=MAP partner.example.test 127.0.0.1'] } } };
  const one = item('1-1', '両方で開く', { instances: { 相手: {} } }, (c) => c.step('開く', '出る', async () => { for (const x of [c, c.app('相手')]) { await x.open(`http://partner.example.test:${b.port}/`); await x.see('代役のページ'); } }));
  s = makeSession({ dir: await tempDir(t0), categories: [category('1', 'c', [one])], config }, fakeUi(), { target: 'web' }, { createSurface: (_v, d) => destination(config, { target: 'web' }).create('.') ?? d }, { headless: true });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await s.done(); assert.equal(s.state.phase, 'finished', s.state.problem?.message);
});

let answered = false;
const TROUBLES = { '/': `<button onclick="throw new Error('だめ http://a.test/x?token=abc')">例外</button><button onclick="Promise.reject(new Error('約束'))">約束</button><button onclick="fetch('/500?token=abc&b')">裏で500</button>
  <button onclick="fetch('/404')">裏で404</button><button onclick="fetch('/fake')">にせの500</button><button onclick="setTimeout(()=>{throw new Error('遅れて')},400)">遅れて</button><a href="/500">500へ</a><label>合言葉<input type=password id=pw></label><button onclick="throw new Error('送れません: '+pw.value)">送る</button><button onclick="throw new Error('x'.repeat(295)+pw.value)">長く送る</button><button onclick="fetch('/p/'+pw.value)">パスで送る</button><button onclick="fetch('/late',{keepalive:true})">残る</button><button onclick="fetch('/q/'+encodeURI(pw.value))">そのまま送る</button><p>いつもの文字</p>`, '/500': status(500, '<p>いつもの文字</p>'), '/p/hunter2-x': status(500), '/late': (q, r) => setTimeout(() => { answered = true; status(503)(q, r); }, 1500), [`/q/${encodeURI('ひみつ a@b/c+%')}`]: status(500), '/404': status(404), '/fake': status(200) };
test('例外と 5xx を、起きたステップの失敗にする。URL の値は伏せる', async (t0) => {
  const { url } = await serve(t0, TROUBLES), all = { pageError: true, serverError: [`${url}**`] };
  const { s, step, t } = await openChrome(t0, url, { arrange: { failOn: all } }); const again = async (failOn, routes) => { await s.clearOwnData(); await s.arrange({ failOn, routes }); await s.open(url); };
  const press = (name) => step(async () => { await t.tap(name); await pause(250); await t.see('いつもの文字'); });
  await assert.rejects(press('例外'), (e) => /受け止められていない例外が起きました: だめ http:\/\/a\.test\/x$/.test(e.message)); await assert.rejects(s.settle(), /だめ/, '片付けるまで覚えている');
  await again(all); await assert.rejects(press('約束'), /例外が起きました: 約束/);
  await again(all); await assert.rejects(press('裏で500'), (e) => e.message === `サーバーが 500 を返しました（GET ${url}500?token=（伏せた値）&（伏せた値））`);
  await again(all); await assert.rejects(press('500へ'), /サーバーが 500 を返しました（GET .*\/500）/);
  // 合わない宛先・4xx・シナリオが返した 500 は、数えない
  await again({ pageError: true, serverError: ['http://127.0.0.1:1/**', /nothing/] }); await press('裏で500'); await s.settle();
  await again({ serverError: true }, [{ url: '**/fake', answer: { status: 500 } }]); await press('裏で404'); await press('にせの500'); await press('例外'); await s.settle(); await assert.rejects(press('裏で500'), /500 を返しました/);
  // 判定の関数や、シナリオが例外を受け止めても、見のがさない。見た目の判定も失敗したら、両方を伝える
  await again(all); await assert.rejects(step(async () => { await t.tap('例外'); await pause(200); await t.see('ない').catch(() => {}); }), /だめ/);
  await again(all); await assert.rejects(step(() => t.check('待つ', () => s.trouble() !== undefined || t.evaluate('押す', () => { document.querySelector('button').click(); }))), /だめ/);
  await again(all); await assert.rejects(step(async () => { await t.tap('例外'); await pause(200); throw new Error('シナリオの失敗'); }), /だめ[^]*このときの失敗: シナリオの失敗/);
  // 入力した秘密の値は、例外の文に混ざっていても伏せる
  await again(all); await assert.rejects(step(async () => { await t.fill({ label: '合言葉' }, 'hunter2-x'); await t.tap('送る'); await pause(200); await t.see('いつもの文字'); }), (e) => /送れません: （伏せた値）/.test(e.message) && !e.message.includes('hunter2') && e.message.split('送れません').length === 2);
  // 長い文を短くする切れ目や、URL のパスに重なっても、一部も残さない。項目の終わりに気づいたものも同じ
  await again(all); await assert.rejects(step(async () => { await t.fill({ label: '合言葉' }, 'hunter2-x'); await t.tap('長く送る'); await pause(200); await t.see('いつもの文字'); }), (e) => e.message.endsWith('…') && !e.message.includes('hunt'));
  await again(all); await assert.rejects(step(async () => { await t.fill({ label: '合言葉' }, 'hunter2-x'); await t.tap('パスで送る'); await pause(300); await t.see('いつもの文字'); }), (e) => /\/p\/（伏せた値）/.test(e.message) && !e.message.includes('hunt')); await assert.rejects(s.settle((x) => x.replaceAll('hunter2-x', '＊')), /\/p\/＊/);
  const odd = 'ひみつ a@b/c+%'; await again(all); await assert.rejects(step(async () => { await t.fill({ label: '合言葉' }, odd); await t.tap('そのまま送る'); await pause(300); await t.see('いつもの文字'); }), (e) => /\/q\/（伏せた値）/.test(e.message) && !/%|a@b/.test(e.message));
  // 添える失敗の文でも、URL のクエリーは出さない
  await again(all); await assert.rejects(step(async () => { await t.tap('裏で500'); await pause(250); throw new Error('page.goto: Timeout at http://a.test/x?token=abc'); }), (e) => /このときの失敗: page\.goto.*a\.test\/x/.test(e.message) && !e.message.includes('abc'));
  // 前の項目で始めた通信の答えは、次の項目の失敗にしない
  await again(all); await step(() => t.tap('残る')); await pause(200); await again(all); await pause(1800); assert.ok(answered, '答えは返っている'); await press('裏で404'); await s.settle();
  // ステップが終わった後に届いたものは、項目の終わりで気づく
  await again(all); await step(() => t.tap('遅れて')); await pause(600); await assert.rejects(s.settle(), /遅れて/);
  // 書かなければ、これまでどおり。前の項目の分も、持ち越さない
  await again(undefined); for (const x of ['例外', '約束', '裏で500', '500へ']) await press(x); await s.settle();
});
test('5xx を失敗にする設定を、項目ごとに切れる。画面はそのまま残る', async (t0) => {
  let s; t0.after(() => s?.close()); const app = await serve(t0, TROUBLES), port = await freePort(); const config = { name: 'x', timeout: 3000, storage: browserStorage({ reason: 'x' }), app: { dev: { command: `node -e "require('http').createServer((q,r)=>{r.writeHead(302,{location:'${app.url.slice(0, -1)}'+q.url});r.end()}).listen(${port},'127.0.0.1')"`, url: `http://127.0.0.1:${port}/` } },
    targets: { web: { kind: 'chrome', app: 'dev', browser: { failOn: { pageError: true, serverError: true } } } } };
  const run = (name) => (c) => c.step('押す', '変わらない', async () => { await c.tap(name); await pause(300); await c.see('いつもの文字'); }); const off = { browser: { failOn: { serverError: false } } };
  s = makeSession({ dir: await tempDir(t0), config, categories: [category('1', 'c', [item('1-1', 'a', off, run('裏で500')), item('1-2', 'b', off, run('例外')), item('1-3', 'c', run('500へ')), item('1-4', 'd', run('裏で404'))])] }, fakeUi(), { target: 'web' }, {}, { headless: true, keepGoing: true });
  await s.handle({ type: 'start', selectors: ['all'] }); await s.done(); assert.deepEqual(results(s.state), { '1-1': 'passed', '1-2': 'failed', '1-3': 'failed', '1-4': 'passed' }, JSON.stringify([...s.reports.values()]));
});
test('前の項目で入力した秘密の値も、後の項目の長い例外から、一部も残さず伏せる', async (t0) => {
  let s; t0.after(() => s?.close()); const port = await freePort(); const config = { name: 'x', timeout: 3000, storage: browserStorage({ reason: 'x' }), app: { dev: { command: `node -e "require('http').createServer((q,r)=>{r.setHeader('content-type','text/html;charset=utf-8');r.end('<label>key<input type=password></label><button>go</button>')}).listen(${port},'127.0.0.1')"`, url: `http://127.0.0.1:${port}/` } },
    targets: { web: { kind: 'chrome', app: 'dev', browser: { failOn: { pageError: true } } } } };
  s = makeSession({ dir: await tempDir(t0), config, categories: [category('1', 'c', [item('1-1', 'a', (c) => c.step('入力', '入る', () => c.fill({ label: 'key' }, 'hunter2-x'))), item('1-2', 'b', (c) => c.step('例外', '出る', async () => { await c.evaluate('起こす', () => { setTimeout(() => { throw new Error('x'.repeat(295) + ['hun', 'ter2-x'].join('')); }); }); await pause(300); await c.see('go'); }))])] }, fakeUi(), { target: 'web' }, {}, { headless: true, keepGoing: true });
  await s.handle({ type: 'start', selectors: ['all'] }); await s.done(); assert.deepEqual(results(s.state), { '1-1': 'passed', '1-2': 'failed' }); const all = JSON.stringify([...s.reports.values()]); assert.match(all, /xxx/); assert.ok(!all.includes('hun'), all.slice(0, 900));
});
test('URL を、パス・全体・正規表現で確かめ、合うまで待つ。違えば、値を伏せて示す', async (t0) => {
  const { url } = await serve(t0, { '/': '<button onclick="setTimeout(()=>history.pushState(0,\'\',\'/login?next=%2Fsecret&x#tok\'),400)">移る</button>' }); const { step, t } = await openChrome(t0, url);
  await step(async () => { await t.seeUrl('/'); await t.tap('移る'); await t.seeUrl('/login'); await t.seeUrl(/\/login\?next=/g); await t.seeUrl('/login?next=%2Fsecret&x'); await t.seeUrl(`${url}login`); });
  await assert.rejects(step(() => t.seeUrl('/settings', { timeout: 200 })), (e) => e.message === `URL が「/settings」のはずですが、「${url}login?next=（伏せた値）&（伏せた値）#（伏せた値）」です（0.2 秒待ちました）`); await assert.rejects(step(() => t.seeUrl('login')), /のようなパスか/);
});
