// 調査用（一時的なもの）。Windows で、選択欄を開いたときの部品と、払う操作の結果を記録する
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WindowsAppSurface } from '../../dist/surfaces/windows-app.js';
import { AgentHelper } from '../../dist/platform/helper.js';

const out = path.resolve('look'); await mkdir(out, { recursive: true }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const h = await AgentHelper.start(process.cwd()); const save = (n, v) => writeFile(path.join(out, n), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const windows = async (n) => { const all = await h.call('list'); await save(`${n}.windows.json`, all); for (const [i, w] of all.entries()) await h.call('capture', { window: w.id, file: path.join(out, `${n}-${i}-${w.owner}.bmp`) }).catch((e) => console.log(n, w.owner, w.title, e.message)); };
const step = async (n, f) => { try { console.log(n, JSON.stringify(await Promise.race([f(), wait(60_000).then(() => '時間切れ')]))?.slice(0, 1500)); } catch (e) { console.log(n, 'NG', e.stack); } };
const page = path.resolve('test/.tmp/native/windows/page.html'), own = await readFile(page, 'utf8');
const open = async () => { const s = new WindowsAppSurface({ kind: 'windows-app', path: path.resolve('test/.tmp/native/windows/Fixture.exe'), identifier: 'jp.tomk79.anomalyhunt.fixture' }, 'look', process.cwd()); await s.preflight(); await s.launch({ url: '', area: { x: 0, y: 30, width: 1500, height: 1000 } }); await wait(2000); return s; };
await step('select', async () => {
  const s = await open(); const pid = s.child.pid;
  await s.reveal({ testId: 'color' }); await wait(500); const [f] = await s.find({ testId: 'color' }); console.log('欄', JSON.stringify({ ...f, node: undefined }));
  await s.tap({ x: f.rect.x + f.rect.width / 2, y: f.rect.y + f.rect.height / 2 }, undefined, f);
  for (const ms of [200, 1000]) { await wait(ms); console.log('緑', ms, JSON.stringify((await s.find({ any: '緑' })).map((x) => ({ ...x, node: { role: x.node.role, name: x.node.name, rect: x.node.rect, path: x.node.path, id: x.node.id } })))); await save(`select-${ms}.tree.json`, await h.call('tree', { pid })); await save(`select-${ms}.appwindows.json`, await h.call('windows', { pid })); await windows(`select-${ms}`); }
  const hit = (await s.find({ any: '緑' })).at(-1);
  if (hit) { await s.tap({ x: hit.rect.x + hit.rect.width / 2, y: hit.rect.y + hit.rect.height / 2 }, undefined, hit); await wait(700); await windows('select-after'); await save('select-after.tree.json', await h.call('tree', { pid })); console.log('後', JSON.stringify((await s.find({ testId: 'color' })).map((x) => x.value)), (await s.find({ text: 'いまの色: 緑' })).length); }
  await s.close(); return 'ok';
});
// 払う操作で、ページに届いたことを記録する
for (const [n, style, twice] of [['二度押しの後', '', true], ['二度押しなし', '', false], ['二度押しの後・選ばせない', 'user-select:none', true]]) await step(n, async () => {
  await writeFile(page, own.replace('</script>', `</script><p id="rec">記録:</p><script>{const r=document.getElementById('rec'),g=document.getElementById('g');g.style.cssText+=';${style}';r.style.cssText='position:fixed;top:0;left:200px;margin:0;font-size:9px;user-select:none';let m=0;for(const k of ['mousedown','mouseup','dblclick','dragstart','dragend','mousemove','pointercancel','selectstart','blur','focus'])window.addEventListener(k,e=>{if(k==='mousemove'){if(e.buttons)m++;return}r.textContent+=' '+k+(m?'('+m+')':'')+(k==='dblclick'?'['+getSelection().toString().replace(/\\n/g,'/')+']':'');m=0},true)}</script>`));
  const s = await open(); const [g] = await s.find({ text: '緑の四角' }), c = { x: g.rect.x + g.rect.width / 2, y: g.rect.y + g.rect.height / 2 };
  const say = async (n) => { await wait(700); console.log('  ', n, JSON.stringify((await s.find({ text: '動き: ' })).map((x) => x.node.name)), JSON.stringify((await s.find({ text: '記録:' })).map((x) => x.node.name)), JSON.stringify((await h.call('list')).map((w) => [w.owner, w.title]))); };
  if (twice) { await s.doubleTap(c); await say('二度'); } const to = (from, by) => [{ x: c.x + from, y: c.y }, { x: c.x + from + by, y: c.y }];
  for (const [w, p] of [['左へ', to(64, -200)], ['右へ', to(-64, 200)], ['左へ、中だけ', to(60, -120)]]) { await s.trace(p, true).catch((e) => console.log('  ', w, 'NG', e.message)); await say(w); }
  await windows(n); await s.close(); return 'ok';
});
await writeFile(page, own); h.close(); process.exit(0);
