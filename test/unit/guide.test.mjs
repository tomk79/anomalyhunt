import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { readGuide, TOPICS } from '../../dist/core/guide.js';
import { tempDir } from '../helper.mjs';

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
  await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), `export default {name:'x',app:{dev:{command:'x',url:'http://127.0.0.1:1'}},storage:{open(){}},views:[]}`);
  const r = await cli(dir, 'check'); assert.equal(r.code, 1); assert.match(r.stderr, /guide scenarios/);
  assert.equal((await cli(dir, 'doctor')).code, 0, 'シナリオを書く前でも、準備を確かめられる');
});
