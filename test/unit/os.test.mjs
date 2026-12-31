// OS ごとの違いを、どの OS の上でも確かめます
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { ElectronSurface } from '../../dist/surfaces/electron.js';
import { WindowsAppSurface } from '../../dist/surfaces/windows-app.js';
import { NOTE_AND_RUN } from '../../dist/core/app.js';
import { defaultViews, runnableTargets, skips, unsupported } from '../../dist/core/targets.js';
import { commandFor, defaultSdk, toolName } from '../../dist/platform/android.js';
import { encodePng, parseBmp } from '../../dist/platform/bitmap.js';
import { appNames, bareName } from '../../dist/platform/bundle.js';
import { inPixels, nativeArea } from '../../dist/platform/desktop.js';
import { AgentHelper, menuName } from '../../dist/platform/helper.js';
import { homeEnv, linuxDisplayEnv } from '../../dist/platform/home.js';
import { killGroup, osOf, THIS_PC } from '../../dist/platform/os.js';
import { dataRoots, placesOf, UsualData, usualPlaces } from '../../dist/platform/snapshot.js';
import { assertDrivable } from '../../dist/surfaces/electron.js';
import { tempDir } from '../helper.mjs';

const at = (...p) => path.join('/h', ...p), ROOT = path.join(import.meta.dirname, '..', '..');

test('OS で動かない実行先を見分け、動くものだけを並べる', () => {
  assert.deepEqual(['darwin', 'win32', 'linux', 'freebsd'].map(osOf), ['macos', 'windows', 'linux', 'linux']); assert.ok(THIS_PC);
  for (const os of ['macos', 'windows', 'linux']) for (const kind of ['chrome', 'electron', 'android-app']) assert.equal(unsupported(kind, os), undefined, `${kind} ${os}`);
  for (const kind of ['safari-ios', 'ios-app', 'mac-app']) { assert.equal(unsupported(kind, 'macos'), undefined); for (const os of ['windows', 'linux']) assert.match(unsupported(kind, os), /macOS だけで動かせます/); }
  assert.equal(unsupported('windows-app', 'windows'), undefined); assert.match(unsupported('windows-app', 'linux'), /Windows だけ/); assert.equal(unsupported('linux-app', 'linux'), undefined); assert.match(unsupported('linux-app', 'macos'), /Linux だけ/);
  assert.deepEqual(defaultViews('macos'), ['pc', 'mobile', 'ios']); assert.deepEqual(defaultViews('linux'), ['pc', 'mobile']);
  const targets = { mac: { kind: 'mac-app' }, win: { kind: 'windows-app' }, lin: { kind: 'linux-app' }, el: { kind: 'electron' } }; assert.deepEqual(runnableTargets(targets, 'windows'), ['win', 'el']); assert.deepEqual(runnableTargets(targets, 'linux'), ['lin', 'el']);
  const to = { name: 'el', view: 'electron' }; assert.equal(skips({ skipOn: ['linux'] }, to, 'linux'), true); assert.equal(skips({ skipOn: ['linux'] }, to, 'macos'), false); assert.equal(skips({ skipOn: ['electron'] }, to, 'macos'), true);
});
test('普段のデータの場所を、OS の決まりどおりに見張る', () => {
  assert.deepEqual(dataRoots('linux', '/h', {}), [at('.config'), at('.local', 'share'), at('.local', 'state'), at('.cache')]);
  assert.equal(dataRoots('linux', '/h', { XDG_DATA_HOME: '/d' })[1], '/d'); assert.equal(dataRoots('linux', '/h', { XDG_DATA_HOME: '' })[1], at('.local', 'share'), '空の指定は、ないのと同じ');
  assert.deepEqual(dataRoots('windows', '/h', {}), [at('AppData', 'Roaming'), at('AppData', 'Local'), at('AppData', 'LocalLow')]); assert.equal(dataRoots('windows', '/h', { APPDATA: '/r' })[0], '/r');
  assert.ok(usualPlaces(['Memo'], 'linux', '/h', {}).includes(at('.config', 'memo')), '小文字の名前も見る'); assert.ok(usualPlaces(['memo'], 'linux', '/h', {}).includes(at('.memo')));
  assert.ok(usualPlaces(['jp.x'], 'macos', '/h', {}).includes(at('Library', 'Preferences', 'jp.x.plist')));
});
test('外から操作できない古い Electron を、起動の前に断る', { skip: process.platform === 'win32' && 'sh のコマンドを使うテストです' }, async (t) => {
  const dir = await tempDir(t), fake = async (says) => { const f = path.join(dir, says); await writeFile(f, `#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] && echo ${says}\n`); await chmod(f, 0o755); return f; };
  await assertDrivable(await fake('function')); await assert.rejects(assertDrivable(await fake('undefined')), (e) => e.kind === 'preflight' && /30\.5\.1/.test(e.hints.join()));
});
test('会社名のフォルダの中にある、製品名のフォルダも見張る', { skip: process.platform === 'darwin' && 'Windows と Linux だけの見張り方です' }, async (t) => {
  const dir = await tempDir(t), key = process.platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME', was = process.env[key]; process.env[key] = dir; t.after(() => { if (was === undefined) delete process.env[key]; else process.env[key] = was; });
  const file = path.join(dir, '会社', 'Memo', 'data.db'); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, '1'); const usual = new UsualData(['memo']); await usual.remember(); assert.equal(await usual.touched(), undefined);
  await writeFile(file, '22'); assert.equal(await usual.touched(), file);
});
test('Windows の Electron では、OS の答える場所が普段のままなら、テスト専用のものに変える', (t) => {
  const require = createRequire(import.meta.url), at = require.resolve('electron'), file = require.resolve('../../ui/windows.cjs'), own = require.cache[at], home = path.resolve('/t/home'), set = {};
  const now = { home: path.resolve('/usual'), appData: path.join(home, 'AppData', 'Roaming'), documents: path.resolve('/usual/Documents') };
  require.cache[at] = { id: at, filename: at, loaded: true, exports: { app: { getPath(n) { if (!now[n]) throw new Error('ない'); return now[n]; }, setPath(n, p) { set[n] = p; } } } }; process.env.ANOMALYHUNT_HOME = home;
  t.after(() => { if (own) require.cache[at] = own; else delete require.cache[at]; delete require.cache[file]; }); require(file);
  assert.equal(set.home, home); assert.equal(set.documents, path.join(home, 'Documents')); assert.ok(!('appData' in set), '中にあるものは変えない'); assert.ok(set.music.startsWith(home)); assert.equal(process.env.ANOMALYHUNT_HOME, undefined);
});
test('テスト専用のホームを、OS ごとの環境変数で伝える', async () => {
  const linux = await homeEnv('/t', 'linux'), windows = await homeEnv('/t', 'windows'), mac = await homeEnv('/t', 'macos');
  assert.equal(linux.HOME, '/t'); assert.equal(linux.XDG_DATA_HOME, path.join('/t', '.local', 'share')); assert.equal(linux.GSETTINGS_BACKEND, 'keyfile');
  assert.equal(windows.USERPROFILE, '/t'); assert.equal(windows.APPDATA, path.join('/t', 'AppData', 'Roaming')); assert.ok(windows.WEBVIEW2_USER_DATA_FOLDER.startsWith(windows.LOCALAPPDATA)); assert.deepEqual(mac, { HOME: '/t', CFFIXED_USER_HOME: '/t' });
  const x11 = linuxDisplayEnv(true), wayland = linuxDisplayEnv(false); assert.equal(x11.GDK_BACKEND, 'x11'); assert.ok('WAYLAND_DISPLAY' in x11 && x11.WAYLAND_DISPLAY === undefined); assert.equal(wayland.GDK_BACKEND, 'wayland'); assert.ok('DISPLAY' in wayland && wayland.DISPLAY === undefined);
});
test('Android の道具の名前と起動の仕方を、OS に合わせる', () => {
  assert.equal(toolName('adb', 'linux'), 'adb'); assert.equal(toolName('adb', 'windows'), 'adb.exe'); for (const n of ['avdmanager', 'd8', 'apksigner']) assert.equal(toolName(n, 'windows'), `${n}.bat`);
  assert.deepEqual(commandFor('/x/adb', ['a b'], 'linux'), ['/x/adb', ['a b'], {}]); assert.deepEqual(commandFor('C:/x/adb.exe', ['a'], 'windows'), ['C:/x/adb.exe', ['a'], {}]);
  const [command, args, options] = commandFor('C:/s d/d8.bat', ['a;b c'], 'windows'); assert.equal(command, 'cmd.exe'); assert.equal(args.at(-1), '""C:/s d/d8.bat" "a;b c""'); assert.equal(options.windowsVerbatimArguments, true);
  assert.equal(defaultSdk('linux', '/h', {}), at('Android', 'Sdk')); assert.equal(defaultSdk('windows', '/h', { LOCALAPPDATA: '/l' }), path.join('/l', 'Android', 'Sdk')); assert.equal(defaultSdk('macos', '/h', {}), at('Library', 'Android', 'sdk'));
});
test('メニューの名前から、選ぶためのキーの印と、割り当てたキーの表記を除く', () => {
  assert.deepEqual(['ファイル(&F)', '&File', '新しいメモ(N)...\tCtrl+N', '開く…', '_Open', '(注)メモ', 'A & B', '終了（X）'].map(menuName), ['ファイル', 'File', '新しいメモ', '開く', 'Open', '(注)メモ', 'A & B', '終了']);
});
test('撮影した画像を PNG にする。向きも色も変わらない', () => {
  const bmp = Buffer.alloc(54 + 16); bmp.write('BM'); bmp.writeUInt32LE(54, 10); bmp.writeInt32LE(2, 18); bmp.writeInt32LE(2, 22); bmp.writeUInt16LE(32, 28);
  [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]].forEach(([r, g, b], i) => bmp.set([b, g, r, 0], 54 + i * 4)); // 下の行から並ぶ
  const png = encodePng(parseBmp(bmp)); assert.equal(png.toString('latin1', 1, 4), 'PNG'); assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [2, 2]);
  const size = png.readUInt32BE(33); assert.equal(png.toString('latin1', 37, 41), 'IDAT'); assert.deepEqual([...inflateSync(png.subarray(41, 41 + size))], [0, 7, 8, 9, 10, 11, 12, 0, 1, 2, 3, 4, 5, 6]);
});
test('拡大した画面では、操作役に本当の画素で伝える', () => {
  assert.deepEqual(nativeArea({ x: 10, y: 20, width: 100, height: 50, scale: 1.5 }), { x: 15, y: 30, width: 150, height: 75 }); assert.deepEqual(nativeArea({ x: 1, y: 2, width: 3, height: 4 }), { x: 1, y: 2, width: 3, height: 4 });
  const r = { x: 1, y: 2, width: 3, height: 4 }; assert.deepEqual(inPixels(r), process.platform === 'darwin' ? r : { ...r, pixels: true }); assert.equal(inPixels(null), null);
});
test('配布の形のアプリから、普段のデータの場所に付く名前を読む', async (t) => {
  assert.deepEqual(['/a/Memo.app', '/a/Memo.exe', '/a/Memo.AppImage', '/a/memo'].map(bareName), ['Memo', 'Memo', 'Memo', 'memo']);
  const dir = await tempDir(t); await mkdir(path.join(dir, 'resources', 'app'), { recursive: true }); await writeFile(path.join(dir, 'resources', 'app', 'package.json'), '{"name":"memo-app","productName":"メモ"}'); await writeFile(path.join(dir, 'memo'), '', { mode: 0o755 });
  const names = await appNames(path.join(dir, 'memo')); assert.ok(names.includes('memo-app') && names.includes('メモ'), names.join());
});
test('Windows 用のビルドの始め方は、控えを書いてから、コマンドの終わり方を伝える', async (t) => {
  const note = path.join(await tempDir(t), 'build.pid'); const go = (command, file = note) => spawnSync(process.execPath, ['-e', NOTE_AND_RUN, file, command], { encoding: 'utf8' });
  const ok = go('echo built'); assert.equal(ok.status, 0); assert.match(ok.stdout, /built/); assert.equal(await readFile(note, 'utf8'), String(ok.pid)); assert.equal(go('exit 3').status, 3); assert.equal(go('echo x', path.join(note, 'none', 'x')).status, 97, '控えを書けなければ、始めない');
});
test('始めたプロセスを、その下のものごと止める', { timeout: 20_000 }, async () => {
  const { spawn } = await import('node:child_process'), { GROUPED, groupAlive } = await import('../../dist/platform/os.js');
  const c = spawn(process.execPath, ['-e', "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); setInterval(() => {}, 1000); console.log('go')"], { ...GROUPED, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => c.stdout.once('data', r)); assert.equal(await groupAlive(c.pid), true); const gone = new Promise((r) => c.once('exit', r)); await killGroup(c); await gone;
  for (let i = 0; i < 50 && await groupAlive(c.pid); i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(await groupAlive(c.pid), false);
});
test('Linux の Electron では、開いているダイアログの中身を書き出し、答えで閉じられる', async (t) => {
  const file = path.join(await tempDir(t), 'd.json'), prepare = createRequire(import.meta.url)('../../ui/linux.cjs'), read = async () => JSON.parse(await readFile(file, 'utf8')); let plain = 0, sync;
  const dialog = { showMessageBox: (_w, o) => new Promise((r) => o.signal?.addEventListener('abort', () => r({ response: 1, checkboxChecked: true }))), showMessageBoxSync: (o) => { sync = o; return 0; }, showErrorBox() { throw new Error('出せない'); } };
  prepare({ app: { on() {} }, dialog, safeStorage: { setUsePlainTextEncryption() { plain++; } } }, { file, keys: true, pick: true, tiler: '' }); t.after(() => { delete globalThis.anomalyhuntBoxes; delete globalThis.anomalyhuntPick; });
  assert.equal(plain, 1); assert.deepEqual(await read(), []); const answer = dialog.showMessageBox({}, { message: '消しますか', detail: '戻せません', buttons: ['消す', 'やめる'] });
  const [box] = await read(); assert.deepEqual([box.texts, box.buttons], [['消しますか', '戻せません'], ['消す', 'やめる']]); assert.equal(globalThis.anomalyhuntPick(box.id, 0), true); assert.deepEqual(await answer, { response: 0, checkboxChecked: true }); assert.deepEqual(await read(), []);
  assert.equal(dialog.showMessageBoxSync({ message: 'x' }), 0); assert.equal(sync.message, 'x'); assert.throws(() => dialog.showErrorBox('題', '文'), /出せない/); assert.deepEqual(await read(), [], 'つまずいても残さない'); assert.equal(globalThis.anomalyhuntPick(99, 0), false);
});
test('Windows の操作役は、Linux と同じ命令に答える', async () => {
  const linux = await readFile(path.join(ROOT, 'native', 'linux', 'helper.py'), 'utf8'), windows = await readFile(path.join(ROOT, 'native', 'windows', 'helper.cs'), 'utf8');
  const ops = new Set([...linux.matchAll(/\bop (?:== ('[a-z]+')|in \(([^)]*)\))/g)].map((m) => [0, m[1] ?? m[2]]).flatMap((m) => [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]))); assert.ok(ops.size > 20, [...ops].join());
  // Linux だけの事情のためのもの
  for (const only of ['buttons', 'spot', 'float']) assert.ok(ops.delete(only), only);
  assert.deepEqual([...ops].filter((o) => !windows.includes(`case "${o}"`)), []); await access(path.join(ROOT, 'native', 'windows', 'helper.manifest'));
});
test('Wayland に直に打つ文字を、いつもの配列のキーか、割り当てたキーに直す', async (t) => {
  const py = `import sys; sys.path.insert(0, sys.argv[1]); import json, wayland as w; print(json.dumps([w.CODES[ord(c)] for c in "aA1!z/ "] + [w.CODES[0xff0d], w.CODES[0xffbe], w.CODES[0xffc9], ord("牛") in w.CODES]))`;
  const r = spawnSync('python3', ['-B', '-c', py, path.join(ROOT, 'native', 'linux')], { encoding: 'utf8' }); if (r.error) return t.skip('Python 3 がありません'); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [[30, false], [30, true], [2, false], [2, true], [44, false], [53, false], [57, false], [28, false], [59, false], [88, false], false]);
});

test('Electron: 操作の途中でアプリが答えなくなっても、待ち続けない。時間のかかる操作は、答えていれば待つ', async (t) => {
  const never = new Promise(() => {}), page = { isClosed: () => false }; let stuck = false;
  const s = new ElectronSurface({ kind: 'electron', entry: '.' }, 'x', process.cwd(), undefined); s.proc = { exitCode: null, signalCode: null, kill(signal) { this.signalCode = signal; } };
  // 一覧は答え、続くウィンドウの番号の問い合わせの前に、閉じるまで止まるダイアログが開く
  s.app = { evaluate: async (f) => { if (stuck) return never; if (!/getAllWindows/.test(String(f))) return 0; stuck = true; return [[1, [1, '題名']]]; }, windows: () => [page], browserWindow: () => never };
  t.mock.timers.enable({ apis: ['setTimeout'] }); const pass = async (seconds) => { for (let i = 0; i < seconds; i++) { for (let k = 0; k < 5; k++) await new Promise(setImmediate); t.mock.timers.tick(1000); } };
  let why; s.bounds().catch((e) => { why = e.message; }); await pass(20); assert.equal(why, undefined); await pass(20); assert.match(why, /アプリが答えません/);
  stuck = false; s.app.evaluate = async () => 0; let done; s.page = () => new Promise((r) => { done = () => r({ goBack: async () => {} }); });
  let end = ''; s.back().then(() => { end = '終わった'; }, (e) => { end = e.message; }); await pass(120); assert.equal(end, ''); done(); await pass(1); assert.equal(end, '終わった');
  // 送りかけの操作は取り消せないので、アプリを止める。読むだけなら止めない
  assert.equal(s.proc.signalCode, null); s.app.evaluate = () => never; s.page = () => never; let failed; s.back().catch((e) => { failed = e.message; }); await pass(50); assert.match(failed, /アプリを止めました/); assert.equal(s.proc.signalCode, 'SIGKILL');
  // 手前に出すことも、後から効くと、人の使っている画面からフォーカスを奪う
  s.proc.signalCode = null; s.helper = { call: async () => [] }; s.options = { headless: false }; let front; s.front().catch((e) => { front = e.message; }); await pass(50); assert.match(front, /アプリを止めました/); assert.equal(s.proc.signalCode, 'SIGKILL');
});

test('Electron: 時間切れにしたダイアログのボタンとメニューを、アプリが答えるようになった後で、選ばせない', async (t) => {
  const s = new ElectronSurface({ kind: 'electron', entry: '.' }, 'x', process.cwd(), undefined); s.proc = { exitCode: null, signalCode: null }; s.adrift = true; s.options = { headless: false }; s.page = async () => ({});
  let late; s.app = { evaluate: (f, arg) => arg === undefined ? Promise.resolve(0) : new Promise((r) => { late = async (electron) => r(await f(electron, arg)); }) };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] }); const pass = async (seconds) => { for (let i = 0; i < seconds; i++) { for (let k = 0; k < 5; k++) await new Promise(setImmediate); t.mock.timers.tick(1000); } };
  const chosen = []; globalThis.anomalyhuntPick = (id, i) => { chosen.push(id, i); return true; }; t.after(() => { delete globalThis.anomalyhuntPick; });
  const electron = { Menu: { getApplicationMenu: () => ({ items: [{ label: '道具箱', enabled: true, submenu: { items: [{ label: '数える', enabled: true, click: () => chosen.push('数える') }] } }] }) }, BrowserWindow: { fromId: () => null } };
  const button = { rect: {}, node: { role: 'button', pick: [3, 0] } }, tap = () => s.tap({ x: 0, y: 0 }, undefined, button), menu = () => s.chooseInside(['道具箱', '数える']); // macOS の t.menu は、本物のメニューバーを選ぶ
  for (const [act, after] of [[tap, [3, 0]], [menu, ['数える']]]) {
    let end; act().then(() => { end = 'できた'; }, (e) => { end = e.message; }); await pass(20); assert.match(end, /押せません|アプリが答えない/); await late(electron); await pass(2); assert.deepEqual(chosen, [], '後から選んだ');
    // 期限の間際に選んだときは、答えが届くまで待つ
    end = undefined; act().then(() => { end = 'できた'; }, (e) => { end = e.message; }); await pass(9); await late(electron); await pass(3); assert.equal(end, 'できた'); assert.deepEqual(chosen.splice(0), after);
  }
});
test('Windows の LocalLow は、環境変数から推し量らず、OS の答える場所を見張る', async (t) => {
  const low = path.join(await tempDir(t), 'LocalLow'), other = path.join(await tempDir(t), 'LocalLow'), home = await tempDir(t); let told = low; const start = AgentHelper.start; t.after(() => { AgentHelper.start = start; });
  AgentHelper.start = async () => ({ call: async () => ({ Roaming: path.join(home, 'r'), Local: path.join(home, 'l'), LocalLow: told }), close() {} });
  const s = () => Object.assign(new WindowsAppSurface({ kind: 'windows-app', path: 'x.exe' }, 'x', process.cwd()), { program: { names: ['Memo-unit'] }, helper: { call: async () => ({ LocalLow: low }) } });
  const a = s(); await a.survey(); assert.ok((await placesOf(['Memo-unit'])).includes(path.join(low, 'Memo-unit'))); await a.redirected(home);
  const usual = new UsualData(['Memo-unit']); await usual.remember(); await mkdir(path.join(low, 'Memo-unit'), { recursive: true }); assert.match(await usual.touched(), /Memo-unit/, '起動の後に書かれたら気づく');
  const b = s(); await b.survey(); await assert.rejects(b.redirected(home), (e) => e.kind === 'safety' && /LocalLow/.test(e.message), '普段のデータがあれば、起動しない');
  // 見張っていない場所や、分からない場所なら、起動しない
  for (const x of [other, '']) { told = x; await rm(path.join(low, 'Memo-unit'), { recursive: true, force: true }); const c = s(); await c.survey(); await assert.rejects(c.redirected(home), (e) => e.kind === 'safety'); }
});
test('OS のダイアログの欄に打つときは、打ち始めだけ、欄を確かめ直させる', async () => {
  const s = new ElectronSurface({ kind: 'electron', entry: '.' }, 'x', process.cwd(), undefined), calls = []; s.proc = { pid: 1, exitCode: null, signalCode: null }; s.app = {}; s.helper = { call: async (op, a) => { calls.push([op, a.fresh]); } };
  const field = (value) => ({ node: { path: [1, 2] }, value }); for (const v of ['', '前']) { await s.clearFocused(field(v)); await s.type('あ'); await s.type('い'); }
  assert.deepEqual(calls, [['type', true], ['type', false], ['clear', undefined], ['type', false], ['type', false]]);
});
test('Linux で、同じプロセスが描く、ほかのアプリのダイアログを、テスト中のアプリのものと取り違えない', async (t) => {
  const pair = (items, windows, placed = true, missed = false) => { const r = spawnSync('python3', ['-B', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import json, pairs; a = json.loads(sys.argv[2]); h = pairs.pair(a["items"], a["windows"], {1}, a["placed"]); print(json.dumps(pairs.missed(a["items"], a["windows"], {1}, h) if a.get("missed") else h))', path.join(ROOT, 'native', 'linux'), JSON.stringify({ items, windows, placed, missed })], { encoding: 'utf8' }); if (r.error) return null; assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  const win = (pid, title, rect, more = {}) => ({ pid, title, client: rect, rect, frame: rect, ...more }), at = [100, 100, 600, 180], away = [900, 700, 600, 180], main = win(1, 'アプリ', [0, 0, 1000, 800]); if (!pair([], [])) return t.skip('Python 3 がありません');
  // 題名のないもの。ほかのアプリのものが先に並んでいても、位置で決める
  assert.deepEqual(pair([[9, 'Question', away], [9, 'Question', at], [1, 'アプリ', [0, 0, 1000, 800]]], [win(9, '', at), main]), [false, 0, 1]); assert.deepEqual(pair([[9, 'Question', away]], [win(9, '', at), main]), [false]);
  assert.deepEqual(pair([[9, 'Question', at], [9, 'Question', at]], [win(9, '', at), main]), [false, false], '1つに決まらない');
  // 題名まで同じもの。どちらも画面の真ん中に開くと、見分けられない
  assert.deepEqual(pair([[9, '保存', away], [9, '保存', at]], [win(9, '保存', at), main]), [false, 0]); assert.deepEqual(pair([[9, '保存', away]], [win(9, '保存', at), main]), [false]); assert.deepEqual(pair([[9, '保存', at], [9, '保存', at]], [win(9, '保存', at), main]), [false, false]);
  // アプリが同じものを2つ開き、部品とウィンドウの並びが違う
  assert.deepEqual(pair([[9, '保存', away], [9, '保存', at]], [win(9, '保存', at), win(9, '保存', away), main]), [1, 0]);
  // 影の分だけ大きく伝わるもの（mutter で実際に得た値）と、拡大した画面。倍率で説明できないものは、ほかのアプリのもの
  assert.deepEqual(pair([[9, 'Question', [638, 499, 627, 199]]], [win(9, '', [648, 509, 607, 179], { csd: true })]), [0]); assert.deepEqual(pair([[9, '保存', [900, 700, 800, 400]], [9, '保存', [50, 50, 300, 90]]], [win(9, '保存', at)]), [false, 0]);
  // アプリに付いたダイアログを、扱えないまま残したか。残したなら、伏せる値がないとは言えない。アプリ自身のウィンドウとメニューは数えない
  const missed = (items, windows) => pair(items, windows, true, true); assert.equal(missed([[9, '保存', at], [9, '保存', at]], [win(9, '保存', at), main]), true); assert.equal(missed([], [win(9, '保存', at)]), true); assert.equal(missed([[1, 'アプリ', at]], [win(9, '保存', at)]), true, 'アプリの部品を、代わりに当てない');
  assert.equal(missed([[9, '保存', away], [9, '保存', at]], [win(9, '保存', at), main]), false); assert.equal(missed([], [main, win(9, '', at, { menu: true })]), false); assert.equal(missed([[9, '保存', at]], []), false);
  // 位置の分からない画面と、ウィンドウを調べられない画面。アプリのものかは、別の方法で確かめてある
  assert.deepEqual(pair([[9, 'Question', [0, 0, 600, 180]], [9, '保存', [0, 0, 500, 500]]], [win(9, '', at), win(9, '保存', at), main], false), [0, 1]); assert.deepEqual(pair([[9, '保存', at], [1, 'アプリ', at]], [], true), [null, null]);
});
