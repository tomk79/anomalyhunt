import assert from 'node:assert/strict';
import { mkdir, readdir, symlink, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { browserStorage, customStorage, fileStorage } from '../../dist/index.js';
import { Safety } from '../../dist/core/safety.js';
import { FakeSurface, tempDir } from '../helper.mjs';

const MARK = 'anomalyhunt-test-only:unit';
async function custom(over) {
  const calls = [];
  const s = await customStorage({ name: 'DB', marker: MARK, readMarker: () => MARK, seenByApp: () => MARK, reset: () => { calls.push('reset'); }, ...over }).open('/');
  const surface = new FakeSurface();
  return { calls, surface, safety: new Safety(s, { url: '', marker: s.marker, dir: '', env: {} }, 100) };
}
test('2つの目印が一致したときだけリセットする', async () => {
  const { calls, safety, surface } = await custom({});
  await safety.reset(surface); assert.deepEqual(calls, ['reset']); assert.deepEqual(surface.log, ['clear']);
});
const bad = { 値が違う: () => 'production', 空: () => '', '値がない': () => undefined, 真偽値: () => true, 前方一致だけ: () => `${MARK}2`, 例外: () => { throw new Error('接続できません'); }, 答えがない: () => new Promise(() => {}) };
for (const which of ['readMarker', 'seenByApp']) for (const [name, f] of Object.entries(bad)) {
  test(`${which} が「${name}」なら、何も消さずに中止する`, async () => {
    const { calls, safety, surface } = await custom({ [which]: f });
    await assert.rejects(safety.reset(surface), (e) => e.name === 'AbortError' && e.kind === 'safety');
    assert.deepEqual(calls, []); assert.deepEqual(surface.log, []);
  });
}
test('切り離されていない画面では中止する', async () => {
  const { calls, safety } = await custom({});
  await assert.rejects(safety.reset(new FakeSurface({ isolated: false }))); assert.deepEqual(calls, []);
});
test('目印の形が違う customStorage と、理由のない browserStorage は作れない', () => {
  assert.throws(() => customStorage({ name: 'x', marker: 'prod', readMarker() {}, seenByApp() {}, reset() {} }));
  assert.throws(() => customStorage({ name: 'x', marker: 'anomalyhunt-test-only:', readMarker() {}, seenByApp() {}, reset() {} }));
  assert.throws(() => browserStorage({}));
});

const file = (over = {}) => fileStorage({ env: 'DATA_DIR', seenByApp: ({ marker }) => marker, ...over });
test('fileStorage は専用フォルダの中だけを消し、目印を残す', async (t) => {
  const dir = await tempDir(t); await writeFile(path.join(dir, 'keep.txt'), 'x');
  const s = await file({ seed: ({ dir: d }) => writeFile(path.join(d, 'seed'), '1') }).open(dir);
  const ctx = { url: '', marker: s.marker, dir: s.dir, env: {} };
  assert.equal(s.dir, path.join(dir, '.anomalyhunt', 'storage', 'default')); assert.equal(s.env.DATA_DIR, s.dir);
  await writeFile(path.join(s.dir, 'old'), '1'); await new Safety(s, ctx).reset(new FakeSurface());
  assert.deepEqual((await readdir(s.dir)).sort(), ['.anomalyhunt-test-only', 'seed']);
  assert.equal(await readFile(path.join(dir, 'keep.txt'), 'utf8'), 'x');
  assert.equal(await readFile(path.join(dir, '.anomalyhunt', '.gitignore'), 'utf8'), '*\n');
  assert.equal((await file().open(dir)).marker, s.marker);
});
test('アプリが別のフォルダを名乗ったら中止し、同じフォルダなら進む', async (t) => {
  const dir = await tempDir(t); const other = await tempDir(t); await writeFile(path.join(other, 'daily'), 'x');
  for (const [seen, ok] of [[() => other, false], [({ dir: d }) => d, true]]) {
    const s = await file({ seenByApp: seen }).open(dir); const safety = new Safety(s, { url: '', marker: s.marker, dir: s.dir, env: {} });
    if (ok) await safety.reset(new FakeSurface()); else await assert.rejects(safety.reset(new FakeSurface()));
  }
  assert.deepEqual(await readdir(other), ['daily']);
});
test('目印のない空でないフォルダと、外へのリンクを拒む', async (t) => {
  const a = await tempDir(t); const d = path.join(a, '.anomalyhunt', 'storage', 'default'); await mkdir(d, { recursive: true }); await writeFile(path.join(d, 'daily'), 'x');
  await assert.rejects(file().open(a), { kind: 'safety' }); assert.deepEqual(await readdir(d), ['daily']);
  const outside = await tempDir(t); await writeFile(path.join(outside, 'daily'), 'x');
  const b = await tempDir(t); await mkdir(path.join(b, '.anomalyhunt', 'storage'), { recursive: true }); await symlink(outside, path.join(b, '.anomalyhunt', 'storage', 'default'));
  await assert.rejects(file().open(b), { kind: 'safety' });
  const c = await tempDir(t); await symlink(outside, path.join(c, '.anomalyhunt'));
  await assert.rejects(file().open(c), { kind: 'safety' }); assert.deepEqual(await readdir(outside), ['daily']);
  assert.throws(() => file({ name: '../x' }));
});
test('途中で外へのリンクに差し替えられても、消さない', async (t) => {
  const dir = await tempDir(t); const outside = await tempDir(t); await writeFile(path.join(outside, 'daily'), 'x');
  const s = await file().open(dir); const { rm } = await import('node:fs/promises');
  await rm(s.dir, { recursive: true }); await symlink(outside, s.dir);
  await assert.rejects(new Safety(s, { url: '', marker: s.marker, dir: s.dir, env: {} }).reset(new FakeSurface()));
  assert.deepEqual(await readdir(outside), ['daily']);
});
test('途中の階層がリンクなら、外に何も作らず、何も消さない', async (t) => {
  const outside = await tempDir(t); await writeFile(path.join(outside, 'daily'), 'x'); const dir = await tempDir(t);
  await mkdir(path.join(dir, '.anomalyhunt')); await symlink(outside, path.join(dir, '.anomalyhunt', 'storage'));
  await assert.rejects(file().open(dir), { kind: 'safety' }); assert.deepEqual(await readdir(outside), ['daily']);
  // 始めた後に、親の階層だけを差し替えられた場合
  const b = await tempDir(t); const s = await file().open(b); const { rename, cp } = await import('node:fs/promises'); const root = path.join(b, '.anomalyhunt');
  await cp(path.join(root, 'storage', 'default'), path.join(outside, 'default'), { recursive: true }); await writeFile(path.join(outside, 'default', 'daily'), 'x');
  await rename(path.join(root, 'storage'), path.join(root, 'old')); await symlink(outside, path.join(root, 'storage'));
  await assert.rejects(new Safety(s, { url: '', marker: s.marker, dir: s.dir, env: {} }).reset(new FakeSurface())); assert.ok((await readdir(path.join(outside, 'default'))).includes('daily'));
});
