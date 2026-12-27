import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Adb } from '../../dist/platform/android.js';
import { claim } from '../../dist/platform/claim.js';
import { changed, snapshot } from '../../dist/platform/snapshot.js';
import { tempDir } from '../helper.mjs';

test('普段のデータの変化に、上書き・追加・削除のどれでも気づく', async (t) => {
  const dir = await tempDir(t); const place = path.join(dir, 'app'); const deep = path.join(place, 'a', 'b'); await mkdir(deep, { recursive: true });
  const file = path.join(deep, 'data.db'); await writeFile(file, '大事'); await symlink(dir, path.join(place, 'loop'));
  const places = [place, path.join(dir, 'none')]; const before = await snapshot(places);
  assert.equal(changed(before, await snapshot(places)), undefined);
  // 中のファイルを同じ大きさで上書きしても、上のフォルダの時刻は変わらない
  const at = (await stat(place)).mtimeMs; await writeFile(file, '変更'); assert.equal((await stat(place)).mtimeMs, at);
  assert.equal(changed(before, await snapshot(places)), file);
  let now = await snapshot(places); await writeFile(path.join(deep, 'new'), ''); assert.equal(changed(now, await snapshot(places)), path.join(deep, 'new'));
  now = await snapshot(places); await rm(file); assert.equal(changed(now, await snapshot(places)), file);
  now = await snapshot(places); await mkdir(places[1]); assert.equal(changed(now, await snapshot(places)), places[1]);
});
test('専用の端末は、同時に1つの実行だけが使える', async (t) => {
  const dir = await tempDir(t); const file = path.join(dir, 'anomalyhunt-emulator.pid');
  const release = await claim('emulator', '専用エミュレーター', dir);
  await assert.rejects(claim('emulator', '専用エミュレーター', dir), (e) => e.name === 'AbortError' && e.hints.some((h) => h.includes(file)));
  await release(); assert.deepEqual(await readdir(dir), []);
  // 強制終了で残った印は、引き継ぐ
  const { pid } = spawnSync(process.execPath, ['-e', '']); await writeFile(file, `${pid} x`);
  const again = await claim('emulator', '専用エミュレーター', dir); assert.match(await readFile(file, 'utf8'), new RegExp(`^${process.pid} `));
  // 自分のものでなくなった印は、消さない
  await writeFile(file, '1 other'); await again(); assert.equal(await readFile(file, 'utf8'), '1 other');
});
test('残った印を同時に見つけても、使えるのは1つだけ', async (t) => {
  const dir = await tempDir(t); const { pid } = spawnSync(process.execPath, ['-e', '']);
  for (let i = 0; i < 20; i++) {
    await writeFile(path.join(dir, 'anomalyhunt-simulator.pid'), `${pid} x`);
    const all = await Promise.allSettled(Array.from({ length: 8 }, () => claim('simulator', '専用シミュレーター', dir)));
    const won = all.filter((r) => r.status === 'fulfilled'); assert.ok(won.length <= 1, `${won.length} 件が同時に使えた`);
    for (const r of all) if (r.status === 'rejected') assert.equal(r.reason.name, 'AbortError');
    for (const r of won) await r.value(); await rm(path.join(dir, 'anomalyhunt-simulator.pid'), { force: true });
  }
});
test('端末へ送る値は、コマンドの引数にも、失敗したときの文にも出ない', async (t) => {
  const dir = await tempDir(t); const bin = path.join(dir, 'adb'); await writeFile(bin, `#!/bin/sh\necho "$@" > "${dir}/args"\ncat > "${dir}/stdin"\nexit 1\n`); await chmod(bin, 0o755);
  const e = await new Adb(bin, 'emulator-1').shell('am', 'start', '--es', 'KEY', "ひみつ'の値").then(() => null, (x) => x);
  assert.ok(e); assert.doesNotMatch(`${e.message}${e.cmd}${e.stack}`, /ひみつ/); assert.doesNotMatch(await readFile(path.join(dir, 'args'), 'utf8'), /ひみつ/);
  assert.equal(await readFile(path.join(dir, 'stdin'), 'utf8'), `'am' 'start' '--es' 'KEY' 'ひみつ'\\''の値' </dev/null\n`);
});
