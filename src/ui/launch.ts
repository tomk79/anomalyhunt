import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Rect } from '../types.js';
import type { Command, PanelState, UiPort } from '../session.js';
import { AbortError } from '../core/errors.js';

export interface Ui extends UiPort { onCommand(f: (c: Command) => void): void; closed: Promise<void>; close(): void }

/** 操作パネルと枠を受け持つ Electron を、別のプロセスで起動します。 */
export async function launchUi(): Promise<Ui> {
  const require = createRequire(import.meta.url);
  // 初回は、ここで Electron 本体のダウンロードが走ることがある
  const electron = require('electron') as unknown as string;
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const extra = process.env.ANOMALYHUNT_UI_ARGS?.split(' ').filter(Boolean) ?? [];
  const child = spawn(electron, [...extra, fileURLToPath(new URL('./main.js', import.meta.url))], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let log = ''; child.stderr!.on('data', (d) => { log = (log + d).slice(-2000); });
  let area: Rect = { x: 0, y: 0, width: 1280, height: 800 };
  let listener: (c: Command) => void = () => {};
  const closed = new Promise<void>((r) => child.once('exit', () => r()));
  const send = (m: unknown) => { if (child.connected) child.send(m as object, () => {}); };
  await new Promise<void>((resolve, reject) => {
    child.on('message', (m: any) => { if (m.type === 'ready') { area = m.area; resolve(); } else if (m.type === 'command') listener(m.command); });
    child.once('error', reject);
    child.once('exit', () => reject(new AbortError('操作パネルを起動できませんでした', [log.trim()])));
  });
  return {
    area: () => area, state: (state: PanelState) => send({ type: 'state', state }), frame: (rect) => send({ type: 'frame', rect }),
    onCommand: (f) => { listener = f; }, closed, close: () => { if (child.connected) child.disconnect(); },
  };
}
