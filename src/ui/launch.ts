import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Rect } from '../types.js';
import type { Command, PanelState, UiPort } from '../session.js';
import { AbortError, messageOf } from '../core/errors.js';
import { canPoint } from '../platform/desktop.js';
import { OS, run } from '../platform/os.js';
import { electronBinary } from '../surfaces/electron.js';
import { linuxBrowserArgs, sandboxWorks } from '../surfaces/linux-browser.js';

export interface Ui extends UiPort { onCommand(f: (c: Command) => void): void; /** 閉じ終わり、パネルからの命令もすべて届いた */ closed: Promise<void>; /** パネルを閉じます。人が閉じたときと同じく、書きかけのメモが届きます */ close(): void }
/** 閉じる頼みに応えないパネルを、待つ時間（ミリ秒） */
export const CLOSE_LIMIT = 3000;

/** パネルに使う Electron の本体。設定に書かれていなければ、一緒に入っているものを使います */
export async function panelElectron(dir: string, given?: string): Promise<string> {
  if (given) return electronBinary(dir, given);
  // 初回は、ここで Electron 本体のダウンロードが走ることがある
  try { return createRequire(import.meta.url)('electron') as string; }
  catch (e) { throw new AbortError('操作パネルに使う Electron が見つかりません', ['プロジェクトに electron（28 以降）を入れてください: npm install -D electron', '別の場所にあるものを使うときは、設定の electron に、本体の場所（実行ファイル。macOS では Electron.app も書けます）を書いてください', messageOf(e).split('\n')[0]], 'preflight'); }
}
const LIBS = 'sudo apt install libnss3 libgtk-3-0t64 libgbm1 libasound2t64（Debian・Ubuntu。古い版では、名前の後ろの t64 を外す）';
/** 操作パネルを開ける画面があるか。Linux では、端末だけの環境（CI やコンテナなど）もある */
export const hasScreen = (os = OS, env: NodeJS.ProcessEnv = process.env) => os !== 'linux' || !!(env.DISPLAY || env.WAYLAND_DISPLAY);
/** Electron が、OS の部品が足りずに起動できなかったときの出力から、次にすることを決めます。ほかの理由なら undefined */
export function missingLibrary(log: string): AbortError | undefined {
  const name = /error while loading shared libraries: ([^\s:]+)/.exec(log)?.[1];
  return name ? new AbortError(`操作パネルを起動できませんでした。Electron に要る OS の部品（${name}）がありません`, [`次のものを入れてください: ${LIBS}`, '画面を出さずに動かすなら、操作パネルは要りません: npx anomalyhunt all --headless'], 'preflight') : undefined;
}
export const noScreen = () => new AbortError('画面がないため、操作パネルを開けません（環境変数 DISPLAY も WAYLAND_DISPLAY もありません）', ['画面を出さずに動かす: npx anomalyhunt all --headless', "見えない画面を作って動かす: xvfb-run -s '-screen 0 1920x1200x24' npx anomalyhunt all --exit", '画面のあるコンピューターでは、デスクトップの端末から実行してください'], 'preflight');
/** 本体が起動できるかを、ウィンドウを開かずに確かめます */
export async function assertStarts(electron: string) {
  await run(electron, ['-p', '1'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000, windowsHide: true }).catch((e) => { throw missingLibrary(String(e.stderr)) ?? new AbortError('操作パネルに使う Electron を起動できません', [messageOf(e).trim()], 'preflight'); });
}
/** 画面を出さない実行の、パネルの代わり */
export function noUi(): Ui {
  let done = () => {}; const closed = new Promise<void>((r) => { done = r; });
  return { area: () => ({ x: 0, y: 30, width: 1280, height: 900 }), state: () => {}, frame: () => {}, onCommand: () => {}, closed, close: () => done() };
}
/** 操作パネルと枠を受け持つ Electron を、別のプロセスで起動します。 */
export async function launchUi(find: () => Promise<string>): Promise<Ui> {
  // 本体のダウンロードを待たせた後に、開けないと知らせない
  if (!hasScreen()) throw noScreen(); const electron = await find();
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  // パネルが読むのは、このライブラリに入っているファイルだけ。OS の設定でサンドボックスを使えないときは、使わずに開く
  const linux = OS === 'linux' ? [...linuxBrowserArgs(await canPoint().catch(() => true)), ...(await sandboxWorks(electron) ? [] : ['--no-sandbox'])] : [];
  const extra = process.env.ANOMALYHUNT_UI_ARGS?.split(' ').filter(Boolean) ?? [];
  const child = spawn(electron, [...linux, ...extra, fileURLToPath(new URL('./main.js', import.meta.url))], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let log = ''; child.stderr!.on('data', (d) => { log = (log + d).slice(-2000); });
  let area: Rect = { x: 0, y: 0, width: 1280, height: 800 };
  let listener: (c: Command) => void = () => {};
  // 最後の命令は、プロセスの終了より後に届くことがある
  const drained = new Promise<void>((r) => child.once('disconnect', () => r()));
  const closed = new Promise<void>((r) => child.once('exit', () => { void Promise.race([drained, new Promise((f) => setTimeout(f, 1000).unref())]).then(() => r()); }));
  const send = (m: unknown) => { if (child.connected) child.send(m as object, () => {}); };
  await new Promise<void>((resolve, reject) => {
    child.on('message', (m: any) => { if (m.type === 'ready') { area = m.area; resolve(); } else if (m.type === 'command') listener(m.command); });
    child.once('error', reject);
    child.once('exit', () => reject(missingLibrary(log) ?? new AbortError('操作パネルを起動できませんでした', [log.trim()])));
  });
  return {
    area: () => area, state: (state: PanelState) => send({ type: 'state', state }), frame: (rect) => send({ type: 'frame', rect }),
    onCommand: (f) => { listener = f; }, closed, close: () => { send({ type: 'close' }); setTimeout(() => { if (child.connected) child.disconnect(); }, CLOSE_LIMIT).unref(); },
  };
}
