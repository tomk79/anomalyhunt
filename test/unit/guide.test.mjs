import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { runDoctor } from '../../dist/core/doctor.js';
import { printAll, readGuide, TOPICS } from '../../dist/core/guide.js';
import { tempDir } from '../helper.mjs';

const CONFIG = `export default {name:'x',app:{dev:{command:'x',url:'http://127.0.0.1:1'}},storage:{open(){}},views:['pc','mobile']}`;
const ROOT = path.join(import.meta.dirname, '..', '..');
const cli = (cwd, ...args) => new Promise((resolve) => execFile(process.execPath, [path.join(ROOT, 'dist', 'cli.js'), ...args], { cwd }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr })));

test('設定ファイルのない場所でも、説明書の本文が最後まで表示される', async (t) => {
  const dir = await tempDir(t);
  for (const [topic, { files }] of Object.entries(TOPICS)) {
    const r = await cli(dir, 'guide', topic); assert.equal(r.code, 0, r.stderr);
    for (const f of files) assert.ok(r.stdout.includes((await readFile(path.join(ROOT, f), 'utf8')).trimEnd()), `${topic}: ${f}`);
  }
  assert.equal((await cli(dir, 'guide')).stdout, (await cli(dir, 'guide', 'start')).stdout);
});
test('ない話題を指定すると、ある話題を知らせる', async (t) => {
  const r = await cli(await tempDir(t), 'guide', 'toString'); assert.equal(r.code, 1);
  for (const topic of Object.keys(TOPICS)) assert.ok(r.stderr.includes(`guide ${topic}`), topic);
});
test('どの説明書とシナリオの見本にも、入口の文書とヘルプからたどり着ける', async (t) => {
  const listed = Object.values(TOPICS).flatMap((x) => x.files);
  for (const [folder, pattern] of [['guide', /\.md$/], ['sample/scenarios', /\.mjs$/]]) for (const f of await readdir(path.join(ROOT, folder))) if (pattern.test(f)) assert.ok(listed.includes(`${folder}/${f}`), f);
  const start = await readGuide(); const help = (await cli(await tempDir(t), '--help')).stdout;
  for (const topic of Object.keys(TOPICS)) if (topic !== 'start') { assert.ok(start.includes(`npx anomalyhunt guide ${topic}`), topic); assert.ok(help.includes(topic), topic); }
});
test('設定やシナリオがないときは、次に読む説明書を知らせる', async (t) => {
  const dir = await tempDir(t); const none = await cli(dir, 'check'); assert.equal(none.code, 1); assert.match(none.stderr, /npx anomalyhunt guide/);
  await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), CONFIG);
  const r = await cli(dir, 'check'); assert.equal(r.code, 1); assert.match(r.stderr, /guide scenarios/);
});
test('説明書を書き出せないときは失敗とし、読むのをやめられたときは失敗としない', async () => {
  const broken = (code) => new Writable({ write: (_c, _e, cb) => cb(Object.assign(new Error(code), { code })) });
  await assert.rejects(printAll('x', broken('EIO')), /表示できませんでした: EIO/); await printAll('x', broken('EPIPE'));
});
test('doctor は、設定がなければ全部の表示方法を、あれば使うものだけを確かめる', async (t) => {
  const dir = await tempDir(t);
  const run = async (failing, configPath) => {
    const seen = [], out = [], bad = [];
    const code = await runDoctor(configPath, { cwd: dir, preflight: async ({ name: v }) => { seen.push(v); if (failing.includes(v)) throw new Error('だめ'); }, log: (l) => out.push(l), problem: (_e, p) => bad.push(p) });
    return { code, seen, out: out.join('\n'), bad };
  };
  const all = ['pc', 'mobile', ...(process.platform === 'darwin' ? ['ios'] : [])];
  const some = await run([all.at(-1)]); assert.deepEqual(some.seen, all); assert.equal(some.code, 0, '使わない表示方法が動かなくてもよい'); assert.equal(some.bad.length, 1); assert.match(some.out, /次にすること: npx anomalyhunt guide/);
  assert.equal((await run(all)).code, 1); await assert.rejects(run([], 'nothing.mjs'), /設定ファイルがありません/);
  // シナリオを書く前でも、設定に書いた表示方法を確かめられる
  await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), CONFIG);
  const ok = await run(['ios']); assert.deepEqual(ok.seen, ['pc', 'mobile']); assert.equal(ok.code, 0); assert.doesNotMatch(ok.out, /次にすること/); assert.equal((await run(['mobile'])).code, 1);
});
test('doctor は、アクセシビリティの権限がないとき、シミュレーターを使う実行先にだけ注意を出し、失敗にはしない', { skip: process.platform === 'darwin' ? false : 'macOS だけの権限です' }, async (t) => {
  let dir = await tempDir(t); await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), CONFIG);
  const run = async (trusted, failing = []) => { const out = []; let asked = 0; const code = await runDoctor(undefined, { cwd: dir, preflight: async ({ name }) => { if (failing.includes(name)) throw new Error('だめ'); }, log: (l) => out.push(l), problem: () => {}, canControl: async () => { asked++; return trusted; } }); return { code, out: out.join('\n'), asked }; };
  const no = await run(false); assert.equal(no.code, 0); assert.doesNotMatch(no.out, /アクセシビリティ/, 'pc と mobile には要らない');
  // 読み込んだ設定は覚えられているので、別のフォルダに置く
  dir = await tempDir(t); await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), "export default { name: 'x', storage: { open() {} }, app: { dev: { command: 'x', url: 'http://127.0.0.1:1/' } }, targets: { a: { kind: 'safari-ios', app: 'dev' }, b: { kind: 'chrome', app: 'dev' }, c: { kind: 'android-app', path: 'x.apk' } } };");
  const warned = await run(false); assert.equal(warned.code, 0); assert.equal(warned.asked, 1, '一度だけ確かめる');
  assert.equal(warned.out.match(/! 「アクセシビリティ」の権限がありません/g).length, 2); assert.match(warned.out, /Privacy_Accessibility/); assert.match(warned.out, /アプリごと終了/);
  assert.doesNotMatch((await run(true)).out, /アクセシビリティ/);
  // 準備ができていない実行先には、先に直すことがあるので出さない
  assert.equal((await run(false, ['a', 'c'])).out.match(/! 「アクセシビリティ」/g), null);
});
test('実行のオプションの誤りは、画面を開く前に知らせる', async () => {
  const bad = async (re, ...args) => { const r = await cli(ROOT, ...args, '--config', 'sample/anomalyhunt.config.mjs'); assert.equal(r.code, 1); assert.match(r.stderr, re); };
  await Promise.all([bad(/--headless には、実行する対象/, '--headless'), bad(/--speed の「3」は使えません[^]*0\.5・1・2・4・max/, 'all', '--speed', '3'), bad(/99/, '99', '--headless')]);
});
test('操作パネルに使う Electron がなければ、doctor が失敗として知らせる', async (t) => {
  const run = async (config) => { const dir = await tempDir(t), bad = []; await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), config); const code = await runDoctor(undefined, { cwd: dir, preflight: async () => {}, log: () => {}, problem: (_e, p) => bad.push(p) }); return { code, bad }; };
  assert.deepEqual(await run(CONFIG), { code: 0, bad: [] }); assert.deepEqual(await run(CONFIG.replace("name:'x'", "name:'x',electron:'./ない'")), { code: 1, bad: ['× 操作パネル: '] });
});
test('手順書の中継サーバーは、書いてあるとおりに動く', async (t) => {
  const dir = await tempDir(t), code = (await readFile(path.join(ROOT, 'guide', 'recipes.md'), 'utf8')).replaceAll('\r\n', '\n').match(/```js\n(import http[^]*?)```/)[1]; await writeFile(path.join(dir, 'gateway.mjs'), code);
  const page = '<!doctype html><html><head><title>x</title></head><body>本文</body></html>', free = async () => { const s = createServer().listen(0, '127.0.0.1'); await once(s, 'listening'); const { port } = s.address(); s.close(); return port; };
  const app = createServer(async (q, r) => { if (q.url === '/') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(page); } let b = ''; for await (const d of q) b += d; r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`本物 ${q.method} ${b}`); });
  app.on('upgrade', (_q, s) => { s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'); s.pipe(s); }); app.listen(0, '127.0.0.1'); await once(app, 'listening');
  const port = await free(), child = spawn(process.execPath, [path.join(dir, 'gateway.mjs')], { env: { ...process.env, GATEWAY_PORT: port, UPSTREAM: `http://127.0.0.1:${app.address().port}` }, stdio: ['ignore', 'ignore', 'inherit'] }); t.after(() => { child.kill(); app.close(); app.closeAllConnections(); });
  const at = (p, o) => fetch(`http://127.0.0.1:${port}${p}`, o), text = async (p, o) => (await at(p, o)).text(), out = (u) => `/__out/${encodeURIComponent(u)}`, rules = (r) => at('/__rules', { method: 'POST', body: JSON.stringify(r) });
  for (const until = Date.now() + 10_000; !await at('/').then(() => true, () => false);) { assert.ok(Date.now() < until, '起動しない'); await new Promise((r) => setTimeout(r, 50)); }
  assert.equal(await text('/'), page.replace('<head>', '<head><script src="/__init.js"></script>')); assert.equal(await text('/api/a', { method: 'POST', body: 'あ' }), '本物 POST あ');
  await rules({ stubs: { '/api/a': { json: { v: 1 } }, 'https://a.example/x': { status: 500, json: { v: 2 } }, 'https://b.example/': 'abort' }, init: 'window.first = 1' });
  assert.equal(await text('/api/a?q'), '{"v":1}'); const x = await at(out('https://a.example/x?q=1')); assert.deepEqual([x.status, await x.json()], [500, { v: 2 }]); await assert.rejects(at(out('https://b.example/y'))); assert.equal((await at(out('https://c.example/'))).status, 599);
  // ページの中で動く部分。外部だけを向け直す
  const seen = [], origin = 'http://127.0.0.1:1'; class X { open(_m, u) { seen.push(u); } } const w = { fetch: (u) => { seen.push(u); } };
  new Function('window', 'location', 'XMLHttpRequest', 'Request', await text('/__init.js'))(w, { href: `${origin}/`, origin }, X, class {}); assert.equal(w.first, 1);
  w.fetch('/api'); w.fetch('https://a.example/x'); new X().open('GET', 'https://b.example/'); new X().open('GET', 'blob:http://127.0.0.1:1/z'); assert.deepEqual(seen, ['/api', out('https://a.example/x'), out('https://b.example/'), 'blob:http://127.0.0.1:1/z']);
  await rules({}); assert.equal(await text('/api/a'), '本物 GET ');
  const echo = await new Promise((ok, ng) => { const q = request({ port, host: '127.0.0.1', path: '/hmr', headers: { connection: 'Upgrade', upgrade: 'x' } }); q.on('upgrade', (_r, s) => { s.once('data', (d) => { s.destroy(); ok(String(d)); }); s.write('ping'); }); q.on('error', ng); q.end(); }); assert.equal(echo, 'ping');
});
