// 調査用（一時的なもの）。Windows で、選択欄を開いたときの部品と画面、Chrome の撮影を記録する
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WindowsAppSurface } from '../../dist/surfaces/windows-app.js';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { AgentHelper } from '../../dist/platform/helper.js';

const out = path.resolve('look'); await mkdir(out, { recursive: true }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const h = await AgentHelper.start(process.cwd()); const save = (n, v) => writeFile(path.join(out, n), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const windows = async (n) => { const all = await h.call('list'); await save(`${n}.windows.json`, all); for (const [i, w] of all.entries()) await h.call('capture', { window: w.id, file: path.join(out, `${n}-${i}-${w.owner}.bmp`) }).catch((e) => console.log(n, w.owner, w.title, e.message)); };
const step = async (n, f) => { try { console.log(n, JSON.stringify(await Promise.race([f(), wait(60_000).then(() => '時間切れ')]))?.slice(0, 1500)); } catch (e) { console.log(n, 'NG', e.stack); } };
await step('chrome', async () => {
  const { readFile } = await import('node:fs/promises'); const text = await readFile('test/surface-checks.mjs', 'utf8'); const PAGE = text.match(/PAGE = `([^]*?)`;/)?.[1] ?? '<title>anomalyhunt-frame-test</title><div data-testid=marker style="width:240px;height:180px;background:#f0f">';
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`;
  const s = new ChromiumSurface('pc'); await s.preflight(); await s.launch({ url, area: { x: 0, y: 30, width: 1500, height: 1000 } }); await s.open(url);
  for (const ms of [800, 3000]) { await wait(ms); await windows(`chrome-${ms}`); } await writeFile(path.join(out, 'chrome-page.png'), await s.screenshot()); await s.close(); server.close(); return 'ok';
});
await step('select', async () => {
  const s = new WindowsAppSurface({ kind: 'windows-app', path: path.resolve('test/.tmp/native/windows/Fixture.exe'), identifier: 'jp.tomk79.anomalyhunt.fixture' }, 'look', process.cwd());
  await s.preflight(); await s.launch({ url: '', area: { x: 0, y: 30, width: 1500, height: 1000 } }); await wait(2000); const pid = s.child.pid;
  await s.reveal({ testId: 'color' }); await wait(500); const [f] = await s.find({ testId: 'color' }); console.log('欄', JSON.stringify({ ...f, node: undefined }));
  await s.tap({ x: f.rect.x + f.rect.width / 2, y: f.rect.y + f.rect.height / 2 }, undefined, f);
  for (const ms of [200, 1000]) { await wait(ms); console.log('緑', ms, JSON.stringify((await s.find({ any: '緑' })).map((x) => ({ ...x, node: { role: x.node.role, name: x.node.name, rect: x.node.rect, path: x.node.path, id: x.node.id } })))); await save(`select-${ms}.tree.json`, await h.call('tree', { pid })); await save(`select-${ms}.appwindows.json`, await h.call('windows', { pid })); await windows(`select-${ms}`); }
  const hit = (await s.find({ any: '緑' })).at(-1);
  if (hit) { await s.tap({ x: hit.rect.x + hit.rect.width / 2, y: hit.rect.y + hit.rect.height / 2 }, undefined, hit); await wait(700); await windows('select-after'); await save('select-after.tree.json', await h.call('tree', { pid })); console.log('後', JSON.stringify((await s.find({ testId: 'color' })).map((x) => x.value)), (await s.find({ text: 'いまの色: 緑' })).length); }
  // 比べるため、少し長く押したとき
  await s.close(); return 'ok';
});
h.close(); process.exit(0);
