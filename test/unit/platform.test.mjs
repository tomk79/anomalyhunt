import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Adb, pickImage } from '../../dist/platform/android.js';
import { AndroidAppSurface } from '../../dist/surfaces/android-app.js';
import { assertNoBuild, runBuild } from '../../dist/core/app.js';
import { settled, userTemp } from '../../dist/platform/os.js';
import { claim } from '../../dist/platform/claim.js';
import { changed, snapshot } from '../../dist/platform/snapshot.js';
import { fitInto, within } from '../../dist/core/area.js';
import { tempDir } from '../helper.mjs';
/** sh のコマンドや、macOS のフォルダの形を使うテスト */
const POSIX = process.platform === 'win32' && 'Windows では使えないコマンドか、フォルダの形を使うテストです';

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
test('普段のデータの場所にあるリンクの先の変化にも気づく', { skip: POSIX }, async (t) => {
  const dir = await tempDir(t); const place = path.join(dir, 'app'), moved = path.join(dir, 'moved'); await mkdir(place); await mkdir(moved); await writeFile(path.join(moved, 'data.db'), '大事');
  await symlink(moved, path.join(place, 'data')); await symlink(place, path.join(moved, 'back')); await symlink(path.join(dir, 'gone'), path.join(place, 'broken'));
  const before = await snapshot([place]); assert.equal(changed(before, await snapshot([place])), undefined);
  await writeFile(path.join(moved, 'data.db'), '変更'); assert.equal(changed(before, await snapshot([place])), path.join(moved, 'data.db'));
  // サンドボックスの中のリンクは、OS が「書類」などへ張ったもの。利用者がほかで書類を変えても、このアプリのせいにしない
  const box = path.join(dir, 'Library', 'Containers', 'x', 'Data'), docs = path.join(dir, 'Documents'); await mkdir(box, { recursive: true }); await mkdir(docs); await symlink(docs, path.join(box, 'Documents'));
  const at = [path.join(dir, 'Library', 'Containers', 'x')], boxed = await snapshot(at); await writeFile(path.join(docs, 'a'), ''); assert.equal(changed(boxed, await snapshot(at)), undefined);
  // アプリの保存領域にあるリンクは、サンドボックスの中でもたどる。同じ名前の場所を指していても、アプリのデータとみなす
  for (const rel of ['Library/Application Support/store', 'Library/Fonts2']) {
    const store = path.join(dir, `real-${path.basename(rel)}`); await mkdir(store); await writeFile(path.join(store, 'db'), '1'); await mkdir(path.dirname(path.join(box, rel)), { recursive: true }); await symlink(store, path.join(box, rel));
    const was = await snapshot(at); await writeFile(path.join(store, 'db'), '2'); assert.equal(changed(was, await snapshot(at)), path.join(store, 'db'));
  }
  const shared = path.join(dir, 'Library', 'Application Support', 'shared'); await mkdir(shared, { recursive: true }); await symlink(shared, path.join(box, 'Library', 'Application Support', 'shared'));
  const was = await snapshot(at); await writeFile(path.join(shared, 'db'), '2'); assert.equal(changed(was, await snapshot(at)), path.join(shared, 'db'));
  const whole = path.join(dir, 'Library', 'Containers', 'y'); await mkdir(path.join(whole, 'Data'), { recursive: true }); await symlink(path.join(dir, 'Library'), path.join(whole, 'Data', 'Library'));
  const all = await snapshot([whole]); await writeFile(path.join(shared, 'db'), '3!'); assert.ok(changed(all, await snapshot([whole])));
});
test('ビルドの控えを書けなければ、始めたビルドを止める', async (t) => {
  const dir = await tempDir(t); await mkdir(path.join(dir, '.anomalyhunt', 'build.pid.new'), { recursive: true });
  await assert.rejects(runBuild('sleep 1; touch made', dir, {}, () => false), /控えを書けなかった/); await new Promise((r) => setTimeout(r, 1500)); assert.ok(!(await readdir(dir)).includes('made'));
});
test('環境変数 TMPDIR が違う実行どうしでも、排他の印を同じ場所に置く', async (t) => {
  const was = process.env.TMPDIR; t.after(() => { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; }); const a = await userTemp(); process.env.TMPDIR = await tempDir(t); assert.equal(await userTemp(), a); assert.ok(path.isAbsolute(a));
});
test('強制終了で残ったビルドが動いている間は、次のビルドを始めない', { skip: POSIX }, async (t) => {
  const dir = await tempDir(t); const left = spawn('sleep 30', { shell: true, detached: true, stdio: 'ignore' }); const gone = new Promise((r) => left.once('exit', r)); t.after(() => { try { process.kill(-left.pid, 'SIGKILL'); } catch {} });
  await mkdir(path.join(dir, '.anomalyhunt')); const note = path.join(dir, '.anomalyhunt', 'build.pid'); await writeFile(note, String(left.pid));
  await assert.rejects(runBuild('touch made', dir, {}, () => false), (e) => e.kind === 'safety' && e.hints.join().includes(note)); assert.ok(!(await readdir(dir)).includes('made'));
  await assert.rejects(assertNoBuild(dir), { kind: 'safety' }); await writeFile(note, ''); await assert.rejects(assertNoBuild(dir), { kind: 'safety' }); await writeFile(note, String(left.pid));
  process.kill(-left.pid, 'SIGKILL'); await gone;
  // シェルの下の sleep が片付くのは、少し後になることがある
  for (let i = 0; i < 100; i++) { try { process.kill(-left.pid, 0); } catch { break; } await new Promise((r) => setTimeout(r, 20)); }
  await runBuild(`cp "${note}" made`, dir, {}, () => false);
  assert.match(await readFile(path.join(dir, 'made'), 'utf8'), /^\d+$/); assert.deepEqual((await readdir(path.join(dir, '.anomalyhunt'))).sort(), ['.gitignore']);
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
    for (const r of all) if (r.status === 'rejected') assert.equal(r.reason.name, 'AbortError', String(r.reason));
    for (const r of won) await r.value(); await rm(path.join(dir, 'anomalyhunt-simulator.pid'), { force: true });
  }
});
test('Windows で、消している途中のファイルに当たったら、少しの間だけやり直す。ほかのエラーと、ほかの OS では、やり直さない', async () => {
  const busy = (times, code = 'EPERM') => { let n = 0; const act = async () => { if (n++ < times) throw Object.assign(new Error(code), { code }); return n; }; return act; };
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) assert.equal(await settled(busy(2, code), true), 3);
  await assert.rejects(settled(busy(1, 'EEXIST'), true), /EEXIST/); await assert.rejects(settled(busy(1), false), /EPERM/); await assert.rejects(settled(busy(Infinity), true, 100), /EPERM/, '続くなら、そのまま失敗にする');
});
test('端末へ送る値は、コマンドの引数にも、失敗したときの文にも出ない', { skip: POSIX }, async (t) => {
  const dir = await tempDir(t); const bin = path.join(dir, 'adb'); await writeFile(bin, `#!/bin/sh\necho "$@" > "${dir}/args"\ncat > "${dir}/stdin"\nexit 1\n`); await chmod(bin, 0o755);
  const e = await new Adb(bin, 'emulator-1').shell('am', 'start', '--es', 'KEY', "ひみつ'の値").then(() => null, (x) => x);
  assert.ok(e); assert.doesNotMatch(`${e.message}${e.cmd}${e.stack}`, /ひみつ/); assert.doesNotMatch(await readFile(path.join(dir, 'args'), 'utf8'), /ひみつ/);
  assert.equal(await readFile(path.join(dir, 'stdin'), 'utf8'), `'am' 'start' '--es' 'KEY' 'ひみつ'\\''の値' </dev/null\n`);
});
test('エミュレーターは、新しい版を優先し、同じ版では Google Play のないものを選ぶ', () => {
  const i = (api, kind) => `system-images;android-${api};${kind};arm64-v8a`; const all = [i(9, 'google_apis'), i(36, 'google_apis_playstore'), i(36, 'google_apis_ps16k'), i(36, 'default'), i(36, 'google_apis')];
  assert.equal(pickImage(all), i(36, 'google_apis')); assert.equal(pickImage(all.slice(0, 4)), i(36, 'default')); assert.equal(pickImage(all.slice(0, 3)), i(36, 'google_apis_playstore')); assert.equal(pickImage([]), undefined);
});
test('Android の保存ファイルは、デバッグ用なら run-as で、配布用なら管理者の権限があるときだけ読む', async () => {
  const read = async ({ debug, root, name = 'files/a.txt' }) => {
    const s = new AndroidAppSurface({ kind: 'android-app', path: 'x' }, '.'), log = []; s.id = 'com.example.app';
    s.adb = { isOurs: async () => true, raw: async (c) => { log.push(c); return Buffer.from('中身'); }, shell: async (...a) => {
      if (a[0] === 'run-as' && !debug) throw Object.assign(new Error('x'), { stderr: 'run-as: package not debuggable: com.example.app', stdout: '' });
      if (a[0] === 'su' && !root) throw Object.assign(new Error('x'), { stderr: 'su: inaccessible or not found', stdout: '' });
      if (a.includes('ls') && !a.at(-1).endsWith('files/a.txt')) throw Object.assign(new Error('x'), { stderr: 'No such file or directory', stdout: '' });
      return a.includes('id') ? '0\n' : ''; } };
    const body = await s.outside.readFile(name).then(String, (e) => e.message); return { body, log };
  };
  assert.deepEqual(await read({ debug: true, root: true }), { body: '中身', log: ["run-as com.example.app cat 'files/a.txt'"] });
  assert.deepEqual(await read({ root: true }), { body: '中身', log: ["su 0 cat '/data/user/0/com.example.app/files/a.txt'"] });
  assert.match((await read({})).body, /Google Play のない.*guide targets/); for (const c of [{ debug: true }, { root: true }]) assert.match((await read({ ...c, name: 'files/ない' })).body, /「files\/ない」がありません/);
  assert.match((await read({ debug: true, name: '../b' })).body, /相対パス/);
});

test('ウィンドウは、作業領域からはみ出すときだけ、はみ出した向きに寄せる', () => {
  const area = { x: 0, y: 25, width: 1540, height: 1000 };
  // アプリが中央に置いたもの・前の位置に戻したものは、そのまま
  assert.equal(fitInto({ x: 370, y: 200, width: 800, height: 600 }, area), null);
  assert.equal(fitInto({ x: 0, y: 25, width: 1540, height: 1000 }, area), null);
  // 丸めの 1 のずれでは動かさない
  assert.equal(fitInto({ x: -1, y: 25, width: 800, height: 600 }, area), null);
  // 画面の左の外・上の外（メニューバーの下）
  assert.deepEqual(fitInto({ x: -300, y: 200, width: 400, height: 800 }, area), { x: 0, y: 200 });
  assert.deepEqual(fitInto({ x: 100, y: 0, width: 400, height: 800 }, area), { x: 100, y: 25 });
  // 右の操作パネルの下・下の外
  assert.deepEqual(fitInto({ x: 1400, y: 900, width: 400, height: 300 }, area), { x: 1140, y: 725 });
  // 領域より大きい向きは、左上の端に合わせる。もう一度確かめても動かさない
  assert.deepEqual(fitInto({ x: 500, y: 300, width: 1800, height: 600 }, area), { x: 0, y: 300 });
  assert.equal(fitInto({ x: 0, y: 300, width: 1800, height: 600 }, area), null);
  // 並べたときの、右の区画
  assert.deepEqual(fitInto({ x: 200, y: 100, width: 600, height: 400 }, { x: 770, y: 25, width: 770, height: 1000 }), { x: 770, y: 100 });
});

test('ウィンドウが、範囲の中に全部見えているか', () => {
  const screen = { x: -1920, y: 0, width: 1920, height: 1080 };
  assert.equal(within({ x: -1500, y: 100, width: 400, height: 800 }, screen), true);
  assert.equal(within({ x: -100, y: 100, width: 400, height: 800 }, screen), false);
  assert.equal(within({ x: -1900, y: 0, width: 400, height: 1200 }, screen), false);
});
