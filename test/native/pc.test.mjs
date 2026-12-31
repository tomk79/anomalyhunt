// Linux と Windows の PC アプリ（Electron・OS のアプリ）を、本物の画面で動かします。macOS の分は desktop.test.mjs にあります。
// 本物のマウスとキーボードの入力を送るので、1つずつ進めます。実行中は、ほかのアプリを操作しないでください。Linux は test/linux/run.sh で、Docker の中でも動かせます
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { openHelper } from '../../dist/platform/desktop.js';
import { SAMPLE as WEB_SAMPLE, tempDir } from '../helper.mjs';
import { openPanel } from '../ui/open.mjs';
import { hunt, TMP } from './cli.mjs';

const run = promisify(execFile), here = import.meta.dirname, ROOT = path.join(here, '..', '..'), SAMPLE = path.join(ROOT, 'sample', 'electron');
const OS = { linux: 'linux', win32: 'windows' }[process.platform], off = OS ? false : 'Linux と Windows だけのテストです', x11 = off || (process.env.DISPLAY || OS === 'windows' ? false : '本物のマウスを使えない画面です');
// XWayland のない sway でも、OS のアプリは本物のマウスとキーボードで動かせる
const native = x11 && process.env.SWAYSOCK ? off : x11;
const fixture = path.join(TMP, 'native', OS ?? '', OS === 'windows' ? 'Fixture.exe' : 'Fixture'), NAME = 'jp.tomk79.anomalyhunt.fixture';
const build = () => OS === 'windows' ? run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'windows', 'build.ps1')]) : run(path.join(here, 'build.sh'), ['linux']);
/** 一時的な設定を書き、その場所を返します */
async function config(name, target, scenarios, from = path.join(here, 'anomalyhunt.config.mjs')) {
  const dir = path.join(TMP, `run-${name}`), file = path.join(dir, 'anomalyhunt.config.mjs'); await mkdir(dir, { recursive: true });
  // 見本の Electron 以外は、実行先の名前で、できない項目を飛ばす
  await writeFile(file, `import c from ${JSON.stringify(pathToFileURL(from).href)};\nexport default { ...c, scenarios: ${JSON.stringify(scenarios)}, targets: { ${JSON.stringify(target.kind === 'electron' ? 'x' : OS)}: ${JSON.stringify(target)} } };\n`); return file;
}
const sample = path.join(SAMPLE, 'anomalyhunt.config.mjs'), app = { kind: `${OS}-app`, path: fixture, identifier: NAME }, scenarios = (n) => path.join(here, n);
const tools = (more = {}) => config(more.name ?? 'tools', { kind: 'electron', entry: path.join(here, 'electron-tools'), isolation: 'home', ...more.target }, scenarios('scenarios-tools'));

test('Electron: 見本が、ソースからの起動で最後まで通る', { skip: off }, async (t) => { const { code, out } = await hunt(t, sample); assert.equal(code, 0, out); });
test('Electron: 見本が、画面を出さなくても通る', { skip: off }, async (t) => { const { code, out } = await hunt(t, sample, ['--headless']); assert.equal(code, 0, out); });
test('Electron: 配布と同じ形でも、同じシナリオが通る', { skip: off }, async (t) => {
  const dir = path.join(TMP, 'packaged', 'memo'), exe = OS === 'windows' ? '.exe' : ''; await rm(path.dirname(dir), { recursive: true, force: true }); await mkdir(path.dirname(dir), { recursive: true });
  await cp(path.join(ROOT, 'node_modules', 'electron', 'dist'), dir, { recursive: true, dereference: true }); await cp(path.join(SAMPLE, 'app'), path.join(dir, 'resources', 'app'), { recursive: true }); await rename(path.join(dir, `electron${exe}`), path.join(dir, `memo${exe}`));
  const { code, out } = await hunt(t, await config('packaged', { kind: 'electron', path: path.join(dir, `memo${exe}`) }, path.join(SAMPLE, 'scenarios'), sample)); assert.equal(code, 0, out);
});
test('Electron: 保存先を自分で変えるアプリでは、何も消さずに中止する', { skip: off }, async (t) => {
  const dir = await tempDir(t); await writeFile(path.join(dir, 'precious.txt'), '大事');
  const { code, out } = await hunt(t, await config('elsewhere', { kind: 'electron', entry: path.join(here, 'electron-elsewhere'), env: { AH_ELSEWHERE: dir } }, path.join(SAMPLE, 'scenarios'), sample));
  assert.equal(code, 1); assert.match(out, /テスト専用の保存先を使っていないため、何も消さずに中止/); assert.equal(await readFile(path.join(dir, 'precious.txt'), 'utf8'), '大事');
});
test('Electron: OS の保存ダイアログの入力欄に、文字を入れ直せる', { skip: off }, async (t) => { const { code, out } = await hunt(t, await config('dialog', { kind: 'electron', entry: path.join(here, 'electron-dialog') }, scenarios('scenarios-dialog'))); assert.equal(code, 0, out); });
test('Electron: ホームごと分けた起動と保存先・複数のアプリ', { skip: x11 }, async (t) => { const { code, out } = await hunt(t, await tools({ name: 'tools-1', target: { tileWindows: true } }), [], {}, ['01']); assert.equal(code, 0, out); assert.match(out, /結果: 成功 5（/); });
test('Electron: 複数のウィンドウ・ファイル・OS のメニュー', { skip: x11 }, async (t) => { const { code, out } = await hunt(t, await tools({ name: 'tools-2', target: { tileWindows: true } }), [], {}, ['02-1', '02-2', '02-3']); assert.equal(code, 0, out); });
test('Electron: アプリの始まりと終わり・メニューバー・閉じるまで止まるダイアログ', { skip: off }, async (t) => { const { code, out } = await hunt(t, await tools({ name: 'tools-3' }), [], {}, ['03']); assert.equal(code, 0, out); });

test('Electron: アプリが答えなくなっても、止まり続けない。送りかけた操作を、後から効かせない', { skip: off }, async (t) => {
  const { code, out } = await hunt(t, await config('stuck', { kind: 'electron', entry: path.join(here, 'electron-tools'), isolation: 'home' }, scenarios('scenarios-stuck')));
  if (OS === 'linux' && !process.env.DISPLAY) { assert.equal(code, 1, out); assert.match(out, /アプリが答えないため、保存先を確かめられません/); assert.match(out, /成功 2/); } else assert.equal(code, 0, out);
});
test('OS のアプリ: 入力・保存・ダイアログが、モバイルと同じシナリオで通る', { skip: native }, async (t) => { await build(); const { code, out } = await hunt(t, await config('app-1', app, scenarios('scenarios')), [], {}, ['1', '2-1', '2-2', '2-5']); assert.equal(code, 0, out); });
test('OS のアプリ: 部品とスクロールが、モバイルと同じシナリオで通る', { skip: native }, async (t) => { await build(); const { code, out } = await hunt(t, await config('app-2', app, scenarios('scenarios')), [], {}, ['2-6', '2-7', '2-8', '2-9', '2-10', '2-11', '2-12']); assert.equal(code, 0, out); });
test('OS のアプリ: メニューバーから選べる', { skip: native }, async (t) => {
  await build(); const dir = path.join(TMP, 'menu-scenarios'); await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, '1.scenario.mjs'), `import { category, item } from '@tomk79/anomalyhunt';\nexport default category('1', 'メニュー', [item('1-1', 'メニューバーから足す', async (t) => { await t.step('「メモ」から「例を足す」を選ぶ', '一覧に増える', async () => { await t.menu('メモ', '例を足す'); await t.see('メニューから'); await t.see('3 件'); }); })]);\n`);
  const { code, out } = await hunt(t, await config('app-menu', app, dir)); assert.equal(code, 0, out);
});
for (const [title, inner, kept] of [['普段の場所に書く', '', 'precious.txt'], ['普段のファイルを上書きする', 'deep', 'new.txt']]) test(`OS のアプリ: ${title}アプリでは、何も消さずに中止する`, { skip: native }, async (t) => {
  // 本物のホームフォルダには触れない。コマンドに見せるホームフォルダのほうを、一時的なものにする
  await build(); const home = await tempDir(t), usual = path.join(home, ...(OS === 'windows' ? ['AppData', 'Roaming'] : ['.local', 'share']), NAME, inner); await mkdir(usual, { recursive: true }); await writeFile(path.join(usual, kept), '大事');
  const env = OS === 'windows' ? { USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : { HOME: home, XDG_DATA_HOME: '', XDG_CONFIG_HOME: '', XDG_CACHE_HOME: '', XDG_STATE_HOME: '' };
  const { code, out } = await hunt(t, await config(`app-elsewhere${inner}`, { ...app, env: { AH_ELSEWHERE: usual } }, scenarios('scenarios')), [], env);
  assert.equal(code, 1, out); assert.match(out, /普段のデータの場所が書き換わりました/); assert.ok((await readdir(usual)).includes(kept));
});
for (const linked of [false, true]) test(`OS のアプリ: ホーム直下の普段のデータを開いただけでも${linked ? '（別の場所へのリンクでも）' : ''}、何も消さずに中止する`, { skip: native || (OS !== 'linux' && 'Linux だけの置き場所です') }, async (t) => {
  await build(); const home = await tempDir(t), file = path.join(home, `.${NAME}`, 'data.db'), to = linked ? path.join(await tempDir(t), 'personal.db') : file; await mkdir(path.dirname(file)); await writeFile(to, '大事'); if (linked) await symlink(to, file);
  const { code, out } = await hunt(t, await config(`app-open${linked}`, { ...app, env: { AH_KEEP_OPEN: file } }, scenarios('scenarios')), [], { HOME: home, XDG_DATA_HOME: '', XDG_CONFIG_HOME: '', XDG_CACHE_HOME: '', XDG_STATE_HOME: '' });
  assert.equal(code, 1, out); assert.match(out, /普段のデータを開いています/); assert.equal(await readFile(file, 'utf8'), '大事');
});
test('アプリが手前にあるままで、Ctrl+Alt+Space で一時停止と再生を切り替えられる', { skip: x11 }, async (t) => {
  const { panel, phase, text } = await openPanel(t, ['1-1', '--speed', '1'], path.relative(WEB_SAMPLE, path.join(here, 'electron-dialog', '..', '..', '..', 'sample', 'electron', 'anomalyhunt.config.mjs')), { ANOMALYHUNT_TEST_KEY: 'real' });
  const helper = await openHelper(ROOT); t.after(() => helper.close()); const mode = (m) => panel.waitForFunction((x) => document.body.dataset.mode === x, m, { timeout: 5000 });
  await phase('running', 120_000); await panel.waitForFunction(() => document.getElementById('detail').textContent.includes('牛乳'), null, { timeout: 60_000 }); assert.equal(await text('playKey'), 'Ctrl+Alt+Space');
  const press = async () => { const w = (await helper.call('list')).find((w) => !/anomalyhunt/i.test(w.title)); await helper.call('key', { pid: w.pid, key: 'Space', modifiers: ['Control', 'Alt'] }); };
  await press(); await mode('pause'); const at = await text('detail'); await new Promise((r) => setTimeout(r, 1500)); assert.equal(await text('detail'), at);
  await press(); await mode('run'); await phase('finished', 120_000); assert.match(await text('outcome'), /成功 1/);
});
