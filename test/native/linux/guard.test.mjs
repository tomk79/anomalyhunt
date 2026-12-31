// Linux の操作役が、ほかのアプリや、人の操作に影響を残さないことを、本物の画面で確かめます。test/linux/run.sh から動かします
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { AgentHelper } from '../../../dist/platform/helper.js';
import { ElectronSurface } from '../../../dist/surfaces/electron.js';
import { LinuxAppSurface } from '../../../dist/surfaces/linux-app.js';
import { tempDir } from '../../helper.mjs';
import { TMP } from '../cli.mjs';

const other = process.platform !== 'linux' && 'Linux だけの確かめ方です', x11 = other || (!process.env.DISPLAY && 'X11 の画面だけの確かめ方です'), wayland = other || (!(process.env.SWAYSOCK && !process.env.DISPLAY) && 'XWayland のない sway だけの確かめ方です');
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), all = (n) => [n, ...n.children.flatMap(all)];
const until = async (what, f) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await wait(100); } assert.fail(what); };
/** GTK のウィンドウを1つ出すプログラム */
function gtk(t, body, env = {}) {
  const code = `import gi, signal\ngi.require_version('Gtk', '3.0')\nfrom gi.repository import Gtk, GLib\nw = Gtk.Window(title='guard')\nw.set_default_size(400, 300)\n${body}\nw.show_all()\nGtk.main()\n`;
  const c = spawn('python3', ['-c', code], { env: { ...process.env, ...env }, stdio: 'ignore' }); t.after(() => c.kill('SIGKILL')); return c;
}
const helperFor = async (t, env) => { const h = await AgentHelper.start(process.cwd(), env); t.after(() => h.close()); return h; };

for (const [name, env] of [['位置が分かる', { DISPLAY: '' }], ['読み上げの情報だけの', { DISPLAY: '', SWAYSOCK: '' }]]) test(`Wayland: ${name}画面で、ほかのアプリが頼んだファイル選びのダイアログを、操作の対象にしない`, { skip: wayland }, async (t) => {
  // 合図（SIGUSR1）で、ファイルを選ぶダイアログを開き、もう一度の合図で閉じる
  const body = "d = Gtk.FileChooserNative.new('えらぶ', w, Gtk.FileChooserAction.OPEN, None, None)\ndef flip():\n    d.hide() if d.get_visible() else d.show()\n    return True\nGLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, flip)";
  const mine = gtk(t, body, { GTK_USE_PORTAL: '1' }), theirs = gtk(t, body, { GTK_USE_PORTAL: '1' }), h = await helperFor(t, env);
  const dialogs = async (c) => (await h.call('tree', { pid: c.pid }).catch(() => [])).flatMap(all).filter((n) => n.role === 'dialog').length;
  for (const c of [mine, theirs]) await until('ウィンドウが出ない', async () => (await h.call('tree', { pid: c.pid }).catch(() => [])).length);
  theirs.kill('SIGUSR1'); await until('相手のダイアログが出ない', () => dialogs(theirs)); assert.equal(await dialogs(mine), 0, 'ほかのアプリのダイアログ');
  mine.kill('SIGUSR1'); await wait(1500); assert.equal(await dialogs(mine), 0, '混ざっている間は、見分けられない'); await assert.rejects(h.call('tree', { pid: mine.pid, complete: true }), /最後まで読めません/);
  theirs.kill('SIGUSR1'); await until('自分のダイアログが見つからない', () => dialogs(mine)); assert.equal(await dialogs(theirs), 0);
});

test('X11: 見分けられないダイアログが映っていれば、伏せる値がないとは答えない', { skip: x11 }, async (t) => {
  const file = path.join(await tempDir(t), 'id'), mine = gtk(t, `gi.require_version('GdkX11', '3.0')\nfrom gi.repository import GdkX11\nw.realize()\nopen(${JSON.stringify(file)}, 'w').write(str(w.get_window().get_xid()) + '.')`, { GDK_BACKEND: 'x11' }), h = await helperFor(t);
  const id = parseInt(await until('ウィンドウが出ない', async () => (await h.call('windows', { pid: mine.pid }).catch(() => [])).length && readFile(file, 'utf8').catch(() => '')), 10);
  // 1つのプロセスが、同じ題名・大きさ・位置のダイアログを2つ出し、片方だけが、このアプリに付いている。合図で、付いていない方を閉じる
  const theirs = gtk(t, `gi.require_version('GdkX11', '3.0')\nfrom gi.repository import GdkX11\ndef make(to):\n    d = Gtk.Dialog(title='えらぶ')\n    d.set_default_size(300, 200)\n    d.get_content_area().add(Gtk.Label(label='himitsu'))\n    d.realize()\n    if to:\n        d.get_window().set_transient_for(GdkX11.X11Window.foreign_new_for_display(d.get_display(), to))\n    d.show_all()\n    d.move(500, 400)\n    return d\na, b = make(${id}), make(0)\nGLib.timeout_add(300, lambda: (a.move(500, 400), b.move(500, 400)) and False)\nGLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, lambda: b.hide())`, { GDK_BACKEND: 'x11' });
  const read = (complete) => h.call('tree', { pid: mine.pid, complete }).then((v) => v.flatMap(all).filter((n) => n.role === 'dialog').length);
  await until('ダイアログが付かない', async () => (await h.call('windows', { pid: mine.pid })).length === 2); await wait(1500);
  assert.equal(await read(false), 0, '見分けられない'); await assert.rejects(read(true), /最後まで読めません/);
  theirs.kill('SIGUSR1'); await until('1つになっても見つからない', () => read(false)); assert.equal(await read(true), 1);
});

test('X11: 長押しの途中で操作役を止めても、ボタンを押したままにしない', { skip: x11 }, async (t) => {
  const c = gtk(t, '', { GDK_BACKEND: 'x11' }), h = await helperFor(t); const [w] = await until('ウィンドウが出ない', async () => { const all = await h.call('windows', { pid: c.pid }).catch(() => []); return all.length && all; });
  const held = () => { const r = spawnSync('python3', ['-c', "import ctypes as c\nx = c.CDLL('libX11.so.6'); x.XOpenDisplay.restype = c.c_void_p; x.XDefaultRootWindow.restype = c.c_ulong; x.XDefaultRootWindow.argtypes = [c.c_void_p]\nd = x.XOpenDisplay(None); m = c.c_uint(); a = [c.byref(c.c_ulong()) for _ in range(2)] + [c.byref(c.c_int()) for _ in range(4)]\nx.XQueryPointer.argtypes = [c.c_void_p, c.c_ulong] + [c.c_void_p] * 7\nx.XQueryPointer(d, x.XDefaultRootWindow(d), *a, c.byref(m)); print(m.value & 0x100)"], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() !== '0'; };
  void h.call('press', { pid: c.pid, x: w.rect[0] + 200, y: w.rect[1] + 150, seconds: 20 }).catch(() => {}); await until('押されない', held); h.close(); await until('押したまま', () => !held());
});

test('子の部品が多すぎて読み切れなければ、伏せる値がないとは答えない', { skip: other }, async (t) => {
  const c = gtk(t, "b = Gtk.Box()\ns = Gtk.ScrolledWindow()\ns.add(b)\nw.add(s)\nfor i in range(2001):\n    b.add(Gtk.Label(label=''))"), h = await helperFor(t);
  const count = (n) => Math.max(n.children.length, ...n.children.map(count), 0); await until('部品が出ない', async () => (await h.call('tree', { pid: c.pid }).catch(() => [])).some((n) => count(n) === 2000));
  await assert.rejects(h.call('tree', { pid: c.pid, complete: true }), /最後まで読めません/);
});

test('アプリが先に終わっても、アプリの残したプログラムを止めてから、保存先を使い直す', { skip: other }, async (t) => {
  execFileSync(path.join(import.meta.dirname, '..', 'build.sh'), ['linux'], { stdio: 'ignore' }); const dir = await tempDir(t), note = path.join(dir, 'left.pid'), s = new LinuxAppSurface({ kind: 'linux-app', path: path.join(TMP, 'native', 'linux', 'Fixture'), identifier: 'jp.tomk79.anomalyhunt.fixture', env: { AH_LEAVE: note } }, 'guard', dir);
  await writeFile(path.join(dir, 'package.json'), '{}'); t.after(() => s.close()); await s.preflight(); await s.launch({ url: '', area: { x: 0, y: 0, width: 1000, height: 800 } });
  const pid = Number(await until('残るプログラムが始まらない', () => readFile(note, 'utf8').catch(() => ''))), alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } }; assert.ok(alive());
  s.child.kill('SIGTERM'); await until('アプリが終わらない', () => s.child.exitCode !== null || s.child.signalCode !== null); assert.ok(alive(), '親だけが終わった'); await s.halt(); assert.ok(!alive());
});

test('Electron: 重なったダイアログの、奥のものに残る伏せる値にも気づく。控えを読めなければ、映っているとみなす', { skip: other }, async (t) => {
  const dir = await tempDir(t), s = new ElectronSurface({ kind: 'electron', entry: dir }, 'boxes', process.cwd()); t.after(() => s.close());
  await writeFile(path.join(dir, 'package.json'), '{"name":"boxes","main":"main.cjs"}');
  await writeFile(path.join(dir, 'main.cjs'), "const { app, BrowserWindow, dialog } = require('electron'); app.whenReady().then(() => { const w = new BrowserWindow(); w.loadURL('data:text/html,<title>x</title>'); global.ask = (message) => { dialog.showMessageBox({ message }); }; });");
  await s.preflight(); await s.launch({ url: '', area: { x: 0, y: 0, width: 1000, height: 800 } }); assert.equal(await s.shows(['ひみつの値']), false);
  for (const m of ['ひみつの値です', '手前の知らせ']) { await s.app.evaluate((_e, m) => global.ask(m), m); await wait(500); }
  assert.equal(await s.shows(['ひみつの値']), true); assert.equal(await s.shows(['どこにもない値']), false); await writeFile(s.boxFile, '[{'); assert.equal(await s.shows(['どこにもない値']), true);
});

test('Wayland: 通知などの面が重なっていれば、押さない。入力を通すバーも含めて、その中身を画像に残さない', { skip: wayland }, async (t) => {
  const c = gtk(t, ''), h = await helperFor(t, { DISPLAY: '' }), dir = await tempDir(t), file = path.join(dir, 'w.bmp');
  const [w] = await until('ウィンドウが出ない', async () => { const all = await h.call('windows', { pid: c.pid }).catch(() => []); return all.length && all; });
  const at = { pid: c.pid, x: w.rect[0] + 200, y: w.rect[1] + 20 }, tap = () => h.call('tap', at), shoot = () => h.call('capture', { window: w.id, file });
  // 知らせは画面の端を占め、ウィンドウを押しのける。重なるように、置き直す
  const place = () => h.call('bounds', { pid: c.pid, set: { x: 100, y: 0, width: 400, height: 300 } }); await place(); at.x = 300; at.y = 15; await tap(); await shoot();
  const bar = spawn('swaynag', ['-m', 'ひみつの知らせ', '-y', 'overlay', '-e', 'top'], { stdio: 'ignore' }); t.after(() => bar.kill('SIGKILL')); await wait(1000); await place();
  await assert.rejects(tap(), /ほかの面に隠れています/);
  // 重なった所は、どの行も端から端まで同じ色になる。文字の形も、塗った跡の形も残らない
  const plain = async (rows) => { await rm(file, { force: true }); await shoot(); const b = await readFile(file), wide = b.readInt32LE(18); return Array.from({ length: rows }, (_, y) => new Set(Array.from({ length: wide }, (_, x) => b.readInt32LE(54 + (y * wide + x) * 4))).size).every((n) => n === 1); };
  assert.ok(await plain(20), '知らせの文字が写っている');
  bar.kill('SIGKILL'); await wait(500);
  const big = spawn('swaynag', ['-m', '1234', '-f', 'monospace 100', '-y', 'overlay', '-e', 'top'], { stdio: 'ignore' }); t.after(() => big.kill('SIGKILL')); await wait(1000); await h.call('bounds', { pid: c.pid, set: { x: 0, y: 0, width: 400, height: 300 } }); assert.ok(await plain(100), '大きな文字の形が写っている'); big.kill('SIGKILL'); await wait(500);
  // 見えていても入力を背後へ通すバーは、押しても分からない
  const mode = (m) => spawnSync('swaymsg', ['bar', 'guard', 'mode', m], { encoding: 'utf8' }); const on = mode('overlay'); assert.equal(on.status, 0, on.stdout + on.stderr); t.after(() => mode('invisible')); await wait(1500);
  // 文字の並ぶ右端に重ねる
  const screen = JSON.parse(spawnSync('swaymsg', ['-t', 'get_outputs'], { encoding: 'utf8' }).stdout)[0].rect; await h.call('bounds', { pid: c.pid, set: { x: screen.width - 400, y: 0, width: 400, height: 300 } });
  assert.ok(await plain(15), 'バーの文字が写っている');
  mode('invisible'); await wait(500); assert.ok(!await plain(300), '重なっていなければ、ウィンドウの中身が写る'); await place(); await tap(); await shoot(); assert.ok((await readFile(file)).length);
  const left = spawnSync('swaymsg', ['-t', 'get_config'], { encoding: 'utf8' }); assert.ok(!left.stdout.includes('anomalyhunt'));
});
