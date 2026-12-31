// 本物のマウスとキーボードの入力を送るので、1つずつ進めます。実行中は、ほかのアプリを操作しないでください。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { loadConfig } from '../../dist/core/load.js';
import { destination } from '../../dist/core/targets.js';
import { SAMPLE as WEB_SAMPLE, tempDir } from '../helper.mjs';
import { openPanel } from '../ui/open.mjs';
import { hunt, TMP } from './cli.mjs';
import { configFor } from './dirs.mjs';

const run = promisify(execFile); const ROOT = path.join(import.meta.dirname, '..', '..'); const SAMPLE = path.join(ROOT, 'sample', 'electron');
/** 一時的な設定を書き、その場所を返します */
async function config(name, target, { from = path.join(SAMPLE, 'anomalyhunt.config.mjs'), scenarios = path.join(SAMPLE, 'scenarios') } = {}) {
  const dir = path.join(TMP, `run-${name}`); await mkdir(dir, { recursive: true }); const file = path.join(dir, 'anomalyhunt.config.mjs');
  await writeFile(file, `import c from ${JSON.stringify(from)};\nexport default { ...c, scenarios: ${JSON.stringify(scenarios)}, targets: { x: ${JSON.stringify(target)} } };\n`); return file;
}
/** 普段のデータに見立てたフォルダ */
async function precious(t) { const dir = await tempDir(t); await writeFile(path.join(dir, 'precious.txt'), '大事'); return dir; }

test('Electron: 見本が、ソースからの起動で最後まで通る', async (t) => {
  const { code, out } = await hunt(t, path.join(SAMPLE, 'anomalyhunt.config.mjs')); assert.equal(code, 0, out);
});
test('Electron: 配布と同じ形の .app でも、同じシナリオが通る', async (t) => {
  const app = path.join(TMP, 'packaged', 'メモ帳.app'); await rm(path.dirname(app), { recursive: true, force: true }); await mkdir(path.dirname(app), { recursive: true });
  await run('cp', ['-Rc', path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app'), app]);
  await cp(path.join(SAMPLE, 'app'), path.join(app, 'Contents', 'Resources', 'app'), { recursive: true });
  const { code, out } = await hunt(t, await config('packaged', { kind: 'electron', path: app })); assert.equal(code, 0, out);
});
test('Electron: 保存先を自分で変えるアプリでは、何も消さずに中止する', async (t) => {
  const dir = await precious(t);
  const { code, out } = await hunt(t, await config('elsewhere', { kind: 'electron', entry: path.join(import.meta.dirname, 'electron-elsewhere'), env: { AH_ELSEWHERE: dir } }));
  assert.equal(code, 1); assert.match(out, /テスト専用の保存先を使っていないため、何も消さずに中止/); assert.match(out, /isolation: 'home'/); assert.equal(await readFile(path.join(dir, 'precious.txt'), 'utf8'), '大事');
});
test('Electron: OS の保存ダイアログの入力欄に、文字を入れ直せる', async (t) => {
  const dir = path.join(import.meta.dirname, 'electron-dialog');
  const { code, out } = await hunt(t, await config('dialog', { kind: 'electron', entry: dir }, { from: path.join(import.meta.dirname, 'anomalyhunt.config.mjs'), scenarios: path.join(import.meta.dirname, 'scenarios-dialog') })); assert.equal(code, 0, out);
});
const tools = path.join(import.meta.dirname, 'electron-tools'); const toolsFrom = { from: path.join(import.meta.dirname, 'anomalyhunt.config.mjs'), scenarios: path.join(import.meta.dirname, 'scenarios-tools') };
test('Electron: ホームごと分けた起動・複数のアプリとウィンドウ・ファイルを、画面を出さずに確かめる', async (t) => {
  const { code, out } = await hunt(t, await config('tools-hidden', { kind: 'electron', entry: tools, isolation: 'home', tileWindows: true, build: 'exit 1' }, toolsFrom), ['--headless', '--keep-going', '--no-build', '--speed', 'max']);
  assert.equal(code, 0, out); assert.match(out, /結果: 成功 14（/); assert.match(out, /01 {2}起動と保存先: 成功 5/);
});
test('Electron: OS のメニューを選び、人の操作を待つ。項番を指定したときだけ動く', async (t) => {
  const { code, out } = await hunt(t, await config('tools', { kind: 'electron', entry: tools, isolation: 'home' }, toolsFrom), ['2-3', '2-4', '3-5', '3-6', '3-7'], {}, []); assert.equal(code, 0, out);
});
test('macOS: 入力・保存・ダイアログ・選択・スクロールが、モバイルと同じシナリオで通る', async (t) => {
  const { code, out } = await hunt(t, await configFor('mac')); assert.equal(code, 0, out);
});
test('macOS: アプリが手前にあるままで、⌥Space で一時停止と再生を切り替えられる。アプリには空白が入らない', async (t) => {
  const { panel, phase, text } = await openPanel(t, ['1-1', '--speed', '1'], path.relative(WEB_SAMPLE, await configFor('mac')), { ANOMALYHUNT_TEST_KEY: 'real' });
  // 人が押すのと同じ、OS のいちばん手前の入口へ送る。ほかのアプリが ⌥Space を使っている Mac では、そちらが反応して失敗することがある
  const press = () => run('osascript', ['-l', 'JavaScript', '-e', "ObjC.import('CoreGraphics'); for (const down of [true, false]) { const e = $.CGEventCreateKeyboardEvent(null, 49, down); $.CGEventSetFlags(e, $.kCGEventFlagMaskAlternate); $.CGEventPost($.kCGHIDEventTap, e); delay(0.05); }"]);
  const front = async () => (await run('lsappinfo', ['info', '-only', 'name', (await run('lsappinfo', ['front'])).stdout.trim()])).stdout; const mode = (m) => panel.waitForFunction((x) => document.body.dataset.mode === x, m, { timeout: 5000 });
  // 文字を打ち始めてから押す。空白が入れば、続く値の判定で失敗する
  await phase('running', 120_000); await panel.waitForFunction(() => document.getElementById('detail').textContent.includes('牛乳'), null, { timeout: 60_000 }); assert.equal(await text('playKey'), '⌥Space'); assert.match(await front(), /Fixture/);
  await press(); await mode('pause'); const at = await text('detail'); await new Promise((r) => setTimeout(r, 1500)); assert.equal(await text('detail'), at); assert.match(await front(), /Fixture/, 'アプリを背面に回さない');
  await press(); await mode('run'); await phase('finished', 120_000); assert.match(await text('outcome'), /成功 1/);
});
const macApp = path.join(TMP, 'native', 'macos', 'Fixture.app'); const native = { from: path.join(import.meta.dirname, 'anomalyhunt.config.mjs'), scenarios: path.join(import.meta.dirname, 'scenarios') };
test('macOS: 画面を読めないときは、伏せる値が映っているとみなす', async (t) => {
  const { dir, config: c } = await loadConfig(await configFor('mac')); const s = destination(c, { target: 'mac' }).create(dir); t.after(() => s.close());
  await s.preflight(); await s.launch({ url: '', area: { x: 0, y: 30, width: 1400, height: 1000 }, env: {} });
  assert.equal(await s.shows(['画面にない文字']), false);
  const { stdout } = await run('pgrep', ['-f', 'Fixture.app/Contents/MacOS/Fixture']); const pids = stdout.trim().split('\n').map(Number); assert.equal(pids.length, 1);
  process.kill(pids[0], 'SIGSTOP'); try { assert.equal(await s.shows(['画面にない文字']), true); } finally { process.kill(pids[0], 'SIGCONT'); }
});
test('macOS: 普段の場所に書くアプリでは、何も消さずに中止する', async (t) => {
  // 本物のホームフォルダには触れない。コマンドに見せるホームフォルダのほうを、一時的なものにする
  const home = await tempDir(t); const usual = path.join(home, 'Library', 'Application Support', 'jp.tomk79.anomalyhunt.fixture'); await mkdir(usual, { recursive: true }); await writeFile(path.join(usual, 'precious.txt'), '大事');
  const { code, out } = await hunt(t, await config('mac-elsewhere', { kind: 'mac-app', path: macApp, env: { AH_ELSEWHERE: usual } }, native), [], { HOME: home });
  assert.equal(code, 1); assert.match(out, /普段のデータの場所が書き換わりました/); assert.ok((await readdir(usual)).includes('precious.txt'));
});
test('macOS: 普段のファイルを上書きするだけでも、中止する', async (t) => {
  const home = await tempDir(t); const usual = path.join(home, 'Library', 'Application Support', 'jp.tomk79.anomalyhunt.fixture', 'deep'); await mkdir(usual, { recursive: true }); await writeFile(path.join(usual, 'new.txt'), '大事');
  const { code, out } = await hunt(t, await config('mac-overwrite', { kind: 'mac-app', path: macApp, env: { AH_ELSEWHERE: usual } }, native), [], { HOME: home });
  assert.equal(code, 1); assert.match(out, /普段のデータの場所が書き換わりました（.*deep/);
});
test('macOS: App Sandbox が有効なアプリは、起動せずに中止する', async (t) => {
  const dir = await tempDir(t); const app = path.join(dir, 'Boxed.app'); await run('cp', ['-R', macApp, app]);
  const plist = path.join(dir, 'e.plist'); await writeFile(plist, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/></dict></plist>');
  await run('codesign', ['-f', '-s', '-', '--entitlements', plist, app]);
  const { code, out } = await hunt(t, await config('boxed', { kind: 'mac-app', path: app }, native)); assert.equal(code, 1); assert.match(out, /App Sandbox が有効なアプリ/);
});
