import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Rect } from '../types.js';
import type { Command, PanelState, UiPort } from '../session.js';
import { AbortError, messageOf } from '../core/errors.js';
import { canPoint } from '../platform/desktop.js';
import { OS } from '../platform/os.js';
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
/** 画面を出さない実行の、パネルの代わり */
export function noUi(): Ui {
  let done = () => {}; const closed = new Promise<void>((r) => { done = r; });
  return { area: () => ({ x: 0, y: 30, width: 1280, height: 900 }), state: () => {}, frame: () => {}, onCommand: () => {}, closed, close: () => done() };
}
/** 操作パネルと枠を受け持つ Electron を、別のプロセスで起動します。 */
export async function launchUi(electron: string): Promise<Ui> {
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
    child.once('exit', () => reject(new AbortError('操作パネルを起動できませんでした', [log.trim()])));
  });
  return {
    area: () => area, state: (state: PanelState) => send({ type: 'state', state }), frame: (rect) => send({ type: 'frame', rect }),
    onCommand: (f) => { listener = f; }, closed, close: () => { send({ type: 'close' }); setTimeout(() => { if (child.connected) child.disconnect(); }, CLOSE_LIMIT).unref(); },
  };
}
