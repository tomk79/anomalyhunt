import { spawn } from 'node:child_process';
import path from 'node:path';

const CLI = path.join(import.meta.dirname, '..', '..', 'dist', 'cli.js');
export const TMP = path.join(import.meta.dirname, '..', '.tmp');
/** 本物のコマンドで最後まで動かし、終了コードと表示を返します */
export function hunt(t, config, args = [], env = {}, what = ['all']) {
  const cli = spawn(process.execPath, [CLI, ...what, '--config', config, '--speed', '4', '--exit', ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; for (const s of [cli.stdout, cli.stderr]) s.on('data', (d) => { out += d; });
  t.after(() => { if (cli.exitCode === null) cli.kill('SIGTERM'); });
  return new Promise((r) => cli.once('exit', (code) => r({ code, out })));
}
