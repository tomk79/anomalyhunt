import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
  const all = ['pc', 'mobile', 'ios'];
  const some = await run(['ios']); assert.deepEqual(some.seen, all); assert.equal(some.code, 0, '使わない表示方法が動かなくてもよい'); assert.equal(some.bad.length, 1); assert.match(some.out, /次にすること: npx anomalyhunt guide/);
  assert.equal((await run(all)).code, 1); await assert.rejects(run([], 'nothing.mjs'), /設定ファイルがありません/);
  // シナリオを書く前でも、設定に書いた表示方法を確かめられる
  await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), CONFIG);
  const ok = await run(['ios']); assert.deepEqual(ok.seen, ['pc', 'mobile']); assert.equal(ok.code, 0); assert.doesNotMatch(ok.out, /次にすること/); assert.equal((await run(['mobile'])).code, 1);
});
