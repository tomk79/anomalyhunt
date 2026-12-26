import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DEVICE_NAME, IosSimulatorSurface } from '../../dist/surfaces/ios-simulator.js';
import { brokenRun, checkFrame, sampleRuns } from '../surface-checks.mjs';

test('ios: 枠が対象とずれない', () => checkFrame(new IosSimulatorSurface(), ['Device Hub', 'Simulator'], DEVICE_NAME));
sampleRuns('ios', 'dev'); brokenRun('ios');
test('ios: 新しいタブを失敗として知らせ、次へ持ち越さない', async (t) => {
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<meta charset=utf-8><meta name=viewport content="width=device-width"><a href="/other" target="_blank">別タブ</a>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`; const s = new IosSimulatorSurface();
  t.after(async () => { await s.close(); server.close(); server.closeAllConnections(); });
  await s.preflight(); await s.launch({ url }); await s.open(url); await new Promise((r) => setTimeout(r, 800)); await s.settle();
  assert.equal(await s.shows(['別 タブ']), true); assert.equal(await s.shows(['hunter2']), false);
  const [f] = await s.find({ any: '別タブ' }); await s.tap({ x: f.rect.x + 10, y: f.rect.y + 10 }); await new Promise((r) => setTimeout(r, 1500));
  await assert.rejects(s.settle(), /新しいタブ/); await assert.rejects(s.find({ any: '別タブ' }), /新しいタブ/); await assert.rejects(s.shows(['x']), /新しいタブ/);
  await s.clearOwnData(); await s.open(url); await s.settle(); assert.equal((await s.find({ any: '別タブ' })).length, 1);
});
