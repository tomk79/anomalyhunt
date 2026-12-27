// 専用のシミュレーターとエミュレーターで動かします。端末は別なので、同時に進めます。
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { delay } from '../../dist/core/errors.js';
import { loadConfig } from '../../dist/core/load.js';
import { destination } from '../../dist/core/targets.js';
import { captureWindow, listWindows, pixelRatio } from '../../dist/platform/mac.js';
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

describe('モバイルのアプリ', { concurrency: true }, () => {
  for (const name of ['ios', 'android']) test(`${name}: 入力・保存・ダイアログ・選択・スクロール・許可・URL が、同じシナリオで通る`, async (t) => {
    const { code, out } = await hunt(t, await configFor(name)); assert.equal(code, 0, out); assert.match(out, /2-4 \[2\]/);
    await framePosition(t, name);
  });
});
