import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tempDir } from '../helper.mjs';

const dist = path.join(import.meta.dirname, '..', '..', 'dist'), lib = JSON.stringify(pathToFileURL(path.join(dist, 'index.js')).href);
test('すべてが対象外で、1件も動かさなかった実行は、終了コードを 1 にして知らせる', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = await tempDir(t); await mkdir(path.join(dir, 'anomalyhunt'));
  await writeFile(path.join(dir, 'anomalyhunt.config.mjs'), `import { browserStorage, defineConfig } from ${lib};\nexport default defineConfig({ name: 'x', app: { dev: { command: 'exit 1', url: 'http://127.0.0.1:1/' } }, storage: browserStorage({ reason: 'テスト' }) });\n`);
  await writeFile(path.join(dir, 'anomalyhunt', '1.scenario.mjs'), `import { category, item } from ${lib};\nexport default category('1', 'c', [item('1-1', 'x', { skipOn: ['pc'] }, async () => {})]);\n`);
  const { code, out } = await new Promise((r) => execFile(process.execPath, [path.join(dist, 'cli.js'), 'all', '--headless', '--view', 'pc', '--config', path.join(dir, 'anomalyhunt.config.mjs')], { timeout: 30_000 }, (e, a, b) => r({ code: e ? e.code : 0, out: a + b })));
  assert.equal(code, 1, out); assert.match(out, /結果: 対象外 1/); assert.match(out, /1件も動かしていません/);
});
