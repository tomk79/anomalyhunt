// 専用のシミュレーターとエミュレーターで動かします。端末は別なので、同時に進めます。
import assert from 'node:assert/strict';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { describe, test } from 'node:test';
import { delay } from '../../dist/core/errors.js';
import { loadConfig } from '../../dist/core/load.js';
import { destination } from '../../dist/core/targets.js';
import { pixelRatio } from '../../dist/platform/bitmap.js';
import { captureWindow, listWindows } from '../../dist/platform/desktop.js';
import { simctl } from '../../dist/surfaces/ios-simulator.js';
import { drive, tempDir } from '../helper.mjs';
import { hunt } from './cli.mjs';
import { configFor } from './dirs.mjs';

/** 枠を出す場所に、本当にその部品が映っているか。緑の四角の、辺のすぐ内側と外側の色で確かめる */
async function framePosition(t, name) {
  const { dir, config } = await loadConfig(await configFor(name)); const s = destination(config, { target: name }).create(dir); t.after(() => s.close());
  await s.preflight(); await s.launch({ url: '', area: { x: 0, y: 30, width: 1400, height: 1000 }, env: {} });
  const [f] = await s.find({ text: '緑の四角' }); const at = await s.toScreen(f.rect, f); assert.ok(at, 'ウィンドウの大きさが変わりました');
  const w = (await listWindows()).find((x) => name === 'ios' ? x.owner === 'Device Hub' || x.owner === 'Simulator' : x.title.includes('Anomaly_Hunt')); const img = await captureWindow(w.id), k = pixelRatio(img, w.bounds);
  const green = (x, y) => { const [r, g, b] = img.at(Math.round((x - w.bounds.x) * k), Math.round((y - w.bounds.y) * k)); return g > 100 && r < 110 && b < 110; };
  const cx = at.x + at.width / 2, cy = at.y + at.height / 2, d = 3; const edges = (e) => [green(at.x + e, cy), green(at.x + at.width - e, cy), green(cx, at.y + e), green(cx, at.y + at.height - e)];
  assert.deepEqual([edges(d), edges(-d)], [[true, true, true, true], [false, false, false, false]], `${path.basename(dir)}: ${JSON.stringify({ at, window: w.bounds })}`);
  // ダイアログの後ろに見えているものは、画像には写るのに、部品としては伝わらない。それでも、ないとは答えない
  const place = ['場所: ホーム'], none = ['画面にない文字']; assert.deepEqual([await s.shows(place), await s.shows(none)], [true, false]);
  const [del] = await s.find({ role: 'button', name: '削除' }); await s.tap({ x: del.rect.x + del.rect.width / 2, y: del.rect.y + del.rect.height / 2 }); await delay(1500);
  assert.equal((await s.find({ role: 'button', name: 'やめる' })).length, 1); assert.equal(await s.shows(place), true);
  if (name !== 'android') return;
  // 別のアプリに切り替わったら、その画面を製品の画面とみなさない。伏せる値も、ないとは答えない
  await s.adb.shell('am', 'start', '-W', '-a', 'android.settings.SETTINGS'); await delay(1500);
  await assert.rejects(s.find({ role: 'list' }), { name: 'BusyError' }); assert.equal(await s.shows(['画面にない文字']), true);
}

/** 別のプロセスが描く画面（ウェブのページと、共有シート）でも、押した場所と回数が合う */
async function safari(t, s) {
  const web = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end('<!doctype html><meta name="viewport" content="width=device-width"><title>x</title><button style="width:300px;height:150px;touch-action:manipulation" onclick="n.textContent=`押した数 ${++c}`">押す所</button><p id="n"></p><script>let c=0</script>'); }).listen(0, '127.0.0.1'); await once(web, 'listening'); t.after(() => web.close());
  await simctl('openurl', s.device.udid, `http://127.0.0.1:${web.address().port}/`); const c = drive(s.outside.app('com.apple.mobilesafari'), { timeout: 15_000 });
  await c.step(async () => {
    await c.t.doubleTap({ role: 'button', name: '押す所' }); await c.t.see({ text: '押した数 2' });
    await c.t.tap({ testId: 'MoreMenuButton' }); await c.t.tap({ testId: 'ShareButton' }); const copy = { testId: 'actionGroupCell', nth: 0 }; await c.t.see(copy); await delay(1500); await c.t.tap(copy); await c.t.notSee(copy); // 「コピー」を押すと、シートが閉じる
  });
}

/** 端末に入れるファイル・ホーム画面・途中で止めた入力。枠を使わないので、画面を出さずに確かめる */
async function outsideApp(t, name) {
  const { dir, config } = await loadConfig(await configFor(name)); const s = destination(config, { target: name }).create(dir); t.after(() => s.close());
  await s.preflight(true); await s.launch({ url: '', area: { x: 0, y: 30, width: 1400, height: 1000 }, env: {}, headless: true });
  // 元からある同じ中身のファイルは使い回し、消さない。同じ大きさでも中身が違えば、上書きしない
  const file = path.join(await tempDir(t), 'anomalyhunt-元から.txt'); await writeFile(file, 'あ'); const udid = s.device?.udid;
  const place = name === 'android' ? `/sdcard/Download/${path.basename(file)}` : path.join((await simctl('get_app_container', udid, 'com.apple.DocumentsApp', 'groups')).match(/^group\.com\.apple\.FileProvider\.LocalStorage\s+(.+)$/m)[1].trim(), 'File Provider Storage', path.basename(file));
  const [put, read, drop] = name === 'android' ? [() => s.adb.run('push', file, place), async () => (await s.adb.shell('cat', place)).trim(), () => s.adb.shell('rm', '-f', place)] : [() => cp(file, place), () => readFile(place, 'utf8'), () => rm(place, { force: true })];
  await put(); try { await s.outside.addFile(file); await s.dropAdded(); assert.equal(await read(), 'あ'); await writeFile(file, 'い'); await assert.rejects(s.outside.addFile(file), /同じ名前の別のファイル/); assert.equal(await read(), 'あ'); await drop(); await s.outside.addFile(file); await writeFile(file, 'う'); await s.outside.addFile(file); assert.equal(await read(), 'う'); await s.dropAdded(); await assert.rejects(read()); } finally { await drop(); }
  // ホーム画面を相手にしたまま、アプリが手前に出ることがある
  const home = s.outside.app('home'); await s.outside.home(); await home.find({ any: 'x' }); const bare = await home.shows(['画面にない文字']); await s.outside.open(); assert.deepEqual([bare, await home.shows(['画面にない文字'])], [name === 'android', true]); // Android のホーム画面は、壁紙などの読めないウィンドウがあるので、いつも「ないとは言えない」
  if (name === 'ios') return safari(t, s);
  // 打っている途中で止めても、キーボードは元に戻る
  const ime = async () => (await s.adb.shell('settings', 'get', 'secure', 'default_input_method')).trim(), usual = await ime(); await s.clearOwnData(); await s.begin('/'); const c = drive(s, { timeout: 5000 }); const typing = c.step(async () => { await c.t.tap({ label: 'メモの内容' }); await c.t.type('あいうえおかきくけこさしすせそ'); }).catch((e) => e.name);
  for (const until = Date.now() + 20_000; await ime() === usual && Date.now() < until;) await delay(50); assert.notEqual(await ime(), usual); assert.equal(await c.end(), true); assert.equal(await typing, 'StopError'); assert.equal(await ime(), usual);
  // 一度戻せなくても、次の項目の前に戻す。戻せない間は、始めない
  await s.insert('あ').catch(() => {}); assert.notEqual(await ime(), usual); const { shell } = s.adb; s.adb.shell = (...a) => a[0] === 'ime' && a[1] === 'set' ? Promise.resolve('') : shell.apply(s.adb, a); await assert.rejects(s.insertEnd(), /元に戻せませんでした/); await assert.rejects(s.halt(), /元に戻せませんでした/); delete s.adb.shell; await s.halt(); assert.equal(await ime(), usual);
}

describe('モバイルのアプリ', { concurrency: true }, () => {
  for (const name of ['ios', 'android']) test(`${name}: 入力・保存・ダイアログ・選択・スクロール・許可・URL が、同じシナリオで通る`, async (t) => {
    const { code, out } = await hunt(t, await configFor(name)); assert.equal(code, 0, out); assert.match(out, /2-4 \[2\]/);
    // 同じビルドのまま、もう一度。前に置いたウィジェットが残っていない
    if (name === 'android') { const again = await hunt(t, await configFor(name), ['--no-build', '--headless'], {}, ['3-3']); assert.equal(again.code, 0, again.out); }
    await framePosition(t, name);
  });
});
describe('アプリの外', { concurrency: true }, () => { for (const name of ['ios', 'android']) test(`${name}: 元からあるファイルを消さず、手前のアプリを見分け、止めても入力の道具を元に戻す`, (t) => outsideApp(t, name)); });
