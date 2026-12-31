import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { loadProject } from '../dist/core/load.js';
import { ChromiumSurface } from '../dist/surfaces/chromium.js';
import { findMarker } from '../dist/platform/bitmap.js';
import { canCaptureScreen, captureWindow, listWindows } from '../dist/platform/desktop.js';
import { fakeUi, makeSession, results, SAMPLE, freePort } from './helper.mjs';

const PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>anomalyhunt-frame-test</title>
<style>body{margin:0}#m{position:absolute;left:40px;top:90px;width:180px;height:240px;background:#f0f}.far{margin-top:1800px}</style>
<div id=m data-testid=marker></div><button style="position:absolute;top:420px;left:40px;height:44px" onclick="this.textContent='近くも押せた'">近いボタン</button><div class=far><label>隠れたチェック<input type=checkbox style="opacity:0"></label><button onclick="this.textContent='押せた'">遠いボタン</button>
<button aria-label="二重">a</button><button aria-label="二重">b</button><div id=h></div><script>const r=h.attachShadow({mode:'open'});r.innerHTML='<button>影の中</button>'</script></div>`;

/** 枠の位置を、ウィンドウを実際に撮影した画像の中の目印と比べます。画面がロック中でも確かめられます。 */
export async function checkFrame(surface, owner, titlePart) {
  // 権限がないと、ほかのアプリのウィンドウの題名が空になり、撮影もできないので、目印が見つからない理由が分からなくなる
  assert.ok(await canCaptureScreen(), '「画面収録」の権限がありません。システム設定 > プライバシーとセキュリティ > 画面収録とシステムオーディオ録音 で、テストを実行しているターミナル（またはエディタ）を許可し、そのアプリごと終了して開き直してください');
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await surface.preflight(); await surface.launch({ url, area: { x: 0, y: 30, width: 1500, height: 1000 } });
    await surface.open(url); await new Promise((r) => setTimeout(r, 800));
    const [f] = await surface.find({ testId: 'marker' }); const screen = await surface.toScreen(f.rect);
    // 始めて起動した直後は、中身が画面に出るまで、時間がかかることがある
    let seen, looked = []; for (const until = Date.now() + 10_000; !seen && Date.now() < until; await new Promise((r) => setTimeout(r, 300))) { looked = [];
    for (const w of (await listWindows()).filter((x) => owner.some((o) => x.owner.includes(o)) && x.title.includes(titlePart))) {
      const img = await captureWindow(w.id); looked.push([w.title, w.bounds, img.width, img.height, img.at(100, 300)]); const m = findMarker(img, 180 / 240); const px = img.width / w.bounds.width;
      if (m) { seen = { x: w.bounds.x + m.x / px, y: w.bounds.y + m.y / px, width: m.width / px, height: m.height / px }; break; }
    } }
    assert.ok(seen, `撮影した画像の中に目印が見つからない: ${JSON.stringify(looked.length ? looked : await listWindows())}`);
    for (const k of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(screen[k] - seen[k]) <= 1.5, `${k} がずれています: 計算 ${JSON.stringify(screen)} 実際 ${JSON.stringify(seen)}`);
    if (surface.view !== 'ios' && !process.env.SWAYSOCK) { // sway では、ブラウザ自身には動かせない。 ウィンドウを動かすと、枠の位置も同じだけ動く
      const { bounds } = await surface.cdp.send('Browser.getWindowBounds', { windowId: surface.windowId });
      await surface.cdp.send('Browser.setWindowBounds', { windowId: surface.windowId, bounds: { left: bounds.left + 120, top: bounds.top + 40 } }); await new Promise((r) => setTimeout(r, 500));
      const moved = await surface.toScreen(f.rect); assert.deepEqual([Math.round(moved.x - screen.x), Math.round(moved.y - screen.y)], [120, 40]);
    }
    assert.equal((await surface.find({ name: '二重' })).length, 2); assert.equal((await surface.find({ any: '影の中' })).length, 1);
    assert.equal((await surface.find({ role: 'checkbox', name: '隠れたチェック' })).length, 1);
    const [away] = await surface.find({ any: '遠いボタン' }); assert.deepEqual([away.inView, away.offscreen], [false, true]); await surface.reveal({ any: '遠いボタン' }); await new Promise((r) => setTimeout(r, 1200));
    const [b] = await surface.find({ any: '遠いボタン' }); assert.deepEqual([b.inView, b.offscreen], [true, false]);
    await surface.tap({ x: b.rect.x + b.rect.width / 2, y: b.rect.y + b.rect.height / 2 }); await new Promise((r) => setTimeout(r, 300));
    assert.equal((await surface.find({ any: '押せた' })).length, 1);
    if (surface.view === 'ios') {
      await surface.runInPage(['reveal', { testId: 'marker' }]); await surface.s('POST', '/execute/sync', { script: 'scrollTo(0, 150)', args: [] }); await new Promise((r) => setTimeout(r, 800));
      const [n] = await surface.find({ any: '近いボタン' }); await surface.tap({ x: n.rect.x + 20, y: n.rect.y + 20 }); await new Promise((r) => setTimeout(r, 300));
      assert.equal((await surface.find({ any: '近くも押せた' })).length, 1);
    }
    return screen;
  } finally { await surface.close(); server.close(); server.closeAllConnections(); }
}

/** ページの中に描く枠の位置を、ウィンドウを撮影した画像の中の目印と比べます */
export async function checkInPageFrame(surface, owner, titlePart) {
  const server = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await surface.preflight(); await surface.launch({ url, area: { x: 0, y: 30, width: 1500, height: 1000 } }); await surface.open(url); await new Promise((r) => setTimeout(r, 800));
    // 並べて表示する画面では、浮かせないと、撮影のために動かせない
    const tiled = (await listWindows()).find((x) => x.title.includes(titlePart)); if (process.env.SWAYSOCK && tiled) { spawnSync('swaymsg', [`[con_id=${tiled.id}] floating enable, resize set 1200 px 800 px, move absolute position 100 100`]); await new Promise((r) => setTimeout(r, 800)); }
    const [f] = await surface.find({ testId: 'marker' }); assert.equal(await surface.toScreen(f.rect), null, '画面の座標が分かるなら、checkFrame で確かめる');
    const w = (await listWindows()).find((x) => x.title.includes(titlePart)); assert.ok(w, `${owner} のウィンドウが見つかりません`);
    /** 目印のすぐ外側の、左右上下の色。枠の線は、対象の 6px 外にある */
    const around = async () => {
      const image = await captureWindow(w.id), m = findMarker(image, 180 / 240), at = (x, y) => image.at(Math.round(x), Math.round(y));
      assert.ok(m, '目印が写っていません'); const cx = m.x + m.width / 2, cy = m.y + m.height / 2; const line = (dx, dy) => [4, 5, 6, 7].map((d) => at(cx + dx * (m.width / 2 + d), cy + dy * (m.height / 2 + d)));
      return [line(-1, 0), line(1, 0), line(0, -1), line(0, 1)];
    };
    const dark = (sides) => sides.map((l) => l.some(([r, g, b]) => b < 90 && r > 150 && g < 170));
    assert.deepEqual(dark(await around()), [false, false, false, false]); await surface.highlight(f.rect); await new Promise((r) => setTimeout(r, 500));
    const on = await around(); assert.deepEqual(dark(on), [true, true, true, true], JSON.stringify(on)); await surface.highlight(null); await new Promise((r) => setTimeout(r, 500)); assert.deepEqual(dark(await around()), [false, false, false, false], '枠を消せる');
  } finally { await surface.close(); server.close(); server.closeAllConnections(); }
}

/** テストどうしがぶつからないように、サンプルを写し、空いているポートで動かします。 */
export async function openSample(t, view, config = 'anomalyhunt.config.mjs', app) {
  const root = path.join(import.meta.dirname, '.tmp'); await mkdir(root, { recursive: true }); const dir = await mkdtemp(path.join(root, 'sample-'));
  await cp(SAMPLE, dir, { recursive: true, filter: (f) => !/\/(data|dist|\.anomalyhunt)$/.test(f) });
  const project = await loadProject(path.join(dir, config)); const port = String(await freePort());
  const apps = Object.fromEntries(Object.entries(project.config.app).map(([k, a]) => [k, { ...a, url: `http://127.0.0.1:${port}/`, env: { ...a.env, PORT: port } }]));
  const ui = fakeUi(); const s = makeSession({ ...project, config: { ...project.config, app: apps } }, ui, { view, ...(app ? { app } : {}) });
  t.after(async () => { await s.close(); await rm(dir, { recursive: true, force: true }); }); return { s, ui, dir };
}
export function sampleRuns(view, app) {
  test(`${view}: 全件が最後まで動く（${app}）`, async (t) => {
    const { s, ui } = await openSample(t, view, undefined, app);
    // ウィンドウの位置が分からない画面では、枠はページの中に描かれ、操作パネルには届かない
    const inPage = process.platform === 'linux' && !process.env.DISPLAY && t.mock.method(ChromiumSurface.prototype, 'highlight');
    await s.handle({ type: 'start', selectors: ['all'] });
    const end = await ui.until((x) => ['finished', 'failed', 'aborted'].includes(x.phase), 110_000);
    assert.equal(end.phase, 'finished', `${end.current?.id} ${end.problem?.message} ${end.problem?.hints}`);
    assert.deepEqual(results(end), { '1-1': 'passed', '1-2': 'passed', '1-3': 'passed', '2-1': 'passed', '2-2': 'passed', '3-1': 'passed' });
    const shown = inPage ? inPage.mock.calls.filter((c) => c.arguments[0] && !c.error) : ui.frames.filter(Boolean); assert.ok(shown.length > 10); assert.equal(ui.frames.at(-1), null);
    // 起動したままの画面で、カテゴリと項目だけの実行も確かめる
    await s.handle({ type: 'start', selectors: ['3'] }); await ui.until((x) => x.phase === 'finished' && x.progress.total === 1);
    await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.phase === 'finished' && x.current.id === '1-2');
  });
}
export function brokenRun(view) {
  test(`${view}: 不具合があると、その画面で止まり、記録できる`, async (t) => {
    const { s, ui, dir } = await openSample(t, view, 'broken.config.mjs');
    await s.handle({ type: 'start', selectors: ['1-1'] }); const f = await ui.until((x) => ['finished', 'failed', 'aborted'].includes(x.phase), 90_000);
    assert.equal(f.phase, 'failed', f.problem?.message); assert.equal(f.current.id, '1-1'); assert.match(f.current.expect, /一覧の先頭に「牛乳を買う」/);
    await s.handle({ type: 'anomaly' }); const { record } = ui.last;
    const png = await readFile(path.join(dir, record.screenshot)); assert.equal(png.toString('latin1', 1, 4), 'PNG');
    await s.handle({ type: 'draft', kind: 'issue', memo: '追加されない' }); assert.match(ui.last.draft.body, /自動判定の失敗/); assert.equal(ui.last.draft.destination, 'GitHub の tomk79/anomalyhunt');
  });
}
export function unsafeRun(view) {
  test(`${view}: アプリが普段の保存先につながっていたら、何も消さずに中止する`, async (t) => {
    const { s, ui, dir } = await openSample(t, view, 'unsafe.config.mjs');
    const daily = path.join(dir, 'data', 'notes.json'); await mkdir(path.dirname(daily)); await writeFile(daily, '[{"id":"d","text":"普段のメモ","done":false}]');
    const before = await stat(daily);
    await s.handle({ type: 'start', selectors: ['all'] }); const a = await ui.until((x) => ['finished', 'failed', 'aborted'].includes(x.phase));
    assert.equal(a.phase, 'aborted'); assert.match(a.problem.message, /何も消さずに中止/); assert.deepEqual(results(a), {});
    const after = await stat(daily); assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(await readFile(daily, 'utf8'), '[{"id":"d","text":"普段のメモ","done":false}]'); assert.deepEqual(await readdir(path.dirname(daily)), ['notes.json']);
  });
}
