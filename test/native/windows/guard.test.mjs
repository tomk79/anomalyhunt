// Windows の操作役だけの確かめ方。画面は要らない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { AgentHelper, windowsHelper } from '../../../dist/platform/helper.js';
import { tempDir } from '../../helper.mjs';

const skip = process.platform !== 'win32' && 'Windows だけの確かめ方です';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f) => { for (let i = 0; i < 150; i++) { const v = await f(); if (v) return v; await wait(100); } assert.fail(what); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** 主プログラム → すぐに終わる中間のプログラム → 動き続ける作業役。作業役の番号を、ファイルに書く */
const chain = (file, stay) => {
  const worker = `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); setInterval(() => {}, 1000)`;
  const middle = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}], { stdio: 'ignore', detached: true }).unref()`;
  return `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(middle)}], { stdio: 'ignore' }).on('exit', () => { ${stay ? 'setInterval(() => {}, 1000)' : ''} })`;
};
const start = async (t, stay) => {
  const file = path.join(await tempDir(t), '作業役 の番号.txt'), c = spawn(await windowsHelper(process.cwd()), ['run', process.execPath, '-e', chain(file, stay)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; c.stderr.on('data', (d) => { log += d; }); t.after(() => c.kill());
  const worker = Number(await until('作業役が動かない', () => readFile(file, 'utf8').catch(() => '')).catch((e) => { throw new Error(`${e.message}\n${log}`); })); t.after(() => { if (alive(worker)) process.kill(worker); });
  return { c, worker };
};

test('Windows: 間のプログラムが先に終わっても、アプリから生まれたものを見失わず、まとめて止める', { skip, timeout: 120_000 }, async (t) => {
  const h = await AgentHelper.start(process.cwd()); t.after(() => h.close()); const { c, worker } = await start(t, true);
  assert.equal(await h.call('job', { pid: c.pid }), true); assert.ok((await h.call('family', { pid: c.pid })).includes(worker), '作業役を見失った');
  assert.ok(alive(worker)); assert.equal(await h.call('sweep', { pid: c.pid }), 0); assert.ok(!alive(worker), '作業役が残っている');
});
test('Windows: アプリが先に終わったら、残ったものを止めてから、起動役が終わる', { skip, timeout: 120_000 }, async (t) => {
  const { c, worker } = await start(t, false); await until('起動役が終わらない', () => c.exitCode !== null); assert.ok(!alive(worker), '作業役が残っている');
});
test('Windows: 起動役が強制的に止められても、アプリは残らない', { skip, timeout: 120_000 }, async (t) => {
  const { c, worker } = await start(t, true); c.kill('SIGKILL'); await until('作業役が残っている', () => !alive(worker));
});
test('Windows: 空白や引用符を含む引数が、そのまま届き、終わり方も伝わる', { skip, timeout: 120_000 }, async () => {
  const args = ['a b', '"q"', 'c:\\x y\\', '', '日本語', 'run'], c = spawn(await windowsHelper(process.cwd()), ['run', process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1))); process.exitCode = 7', '--', ...args], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let out = ''; c.stdout.setEncoding('utf8').on('data', (d) => { out += d; }); const code = await new Promise((r) => c.on('close', r)); assert.deepEqual(JSON.parse(out), args); assert.equal(code, 7);
});
