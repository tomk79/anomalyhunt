import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { browserStorage, category, item } from '../../dist/index.js';
import { fakeUi, freePort, makeSession, SAMPLE, tempDir } from '../helper.mjs';

const CLI = path.join(import.meta.dirname, '..', '..', 'dist', 'cli.js');
const run = (...args) => new Promise((resolve) => execFile(process.execPath, [CLI, ...args], (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })));

test('画面を出さず、失敗しても最後まで進み、結果をまとめて出す', async () => {
  const r = await run('1', '--headless', '--keep-going', '--speed', 'max', '--config', path.join(SAMPLE, 'broken.config.mjs'));
  assert.equal(r.code, 1, r.out); assert.match(r.out, /× 1-1 失敗/); assert.match(r.out, /結果: .*失敗 \d+/); assert.match(r.out, /^1-3 \[/m, '失敗の後も進む');
  const ok = await run('1-1', '--headless', '--speed', 'max', '--config', path.join(SAMPLE, 'anomalyhunt.config.mjs')); assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /結果: 成功 1/);
});
test('1つの項目で2つの Chrome を動かし、プロファイルと条件を分ける', async (t) => {
  let s; t.after(() => s?.close()); const dir = await tempDir(t), port = await freePort(); const url = `http://127.0.0.1:${port}/`;
  await writeFile(path.join(dir, 'server.cjs'), `let n = 0; require('http').createServer((q, r) => { if (q.url === '/add') n++; r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(q.url === '/' ? '<button onclick="localStorage.me=1;fetch(\\'/add\\')">足す</button><p id=o></p><script>setInterval(async()=>{o.textContent="共有"+await(await fetch("/n")).text()+" 自分"+(localStorage.me??0)+" 幅"+innerWidth},100)</script>' : String(n)); }).listen(${port}, '127.0.0.1');`);
  const one = item('1-1', '届く', { browser: { viewport: { width: 420, height: 400 } }, instances: { 相手: { browser: { viewport: { width: 380, height: 400 } } } } }, (c) => c.step('足す', '両方に出る', async () => {
    const other = c.app('相手'); await other.see('共有0 自分0 幅380'); await c.tap('足す'); await c.see('共有1 自分1 幅420'); await other.see('共有1 自分0 幅380');
  }));
  s = makeSession({ dir, categories: [category('1', 'c', [one])], config: { name: 'x', app: { dev: { command: 'node server.cjs', url } }, storage: browserStorage({ reason: 'x' }), timeout: 4000 } }, fakeUi(), {}, { createSurface: () => new ChromiumSurface('pc') }, { headless: true });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await s.done(); assert.equal(s.state.phase, 'finished', s.state.problem?.message);
});
