import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { freePort, SAMPLE } from '../helper.mjs';

const CLI = path.join(import.meta.dirname, '..', '..', 'dist', 'cli.js');
const SHOTS = process.env.SHOTS; // 見た目の確認用に、パネルの画像を残すフォルダ
/** 本物のコマンドと本物のパネルを起動し、パネルのボタンを押せるようにします。 */
export async function openPanel(t, args, config = 'anomalyhunt.config.mjs', more = {}) {
  const port = await freePort(); const kept = await mkdtemp(path.join(tmpdir(), 'anomalyhunt-panel-')), file = path.join(kept, 'errors.txt'), keyFile = path.join(kept, 'keys.txt'); t.after(() => rm(kept, { recursive: true, force: true }));
  const hook = `./${path.relative(process.cwd(), path.join(import.meta.dirname, 'errors.cjs'))}`;
  const cli = spawn(process.execPath, [CLI, ...args, '--config', path.join(SAMPLE, config)], { env: { ...process.env, ANOMALYHUNT_TEST_ERRORS: file, ANOMALYHUNT_TEST_KEYS: keyFile, ANOMALYHUNT_TEST_KEY: 'fake', ...more, ANOMALYHUNT_UI_ARGS: `--remote-debugging-port=${port} -r ${hook}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [cli.stdout, cli.stderr]) s.on('data', (d) => { log += d; });
  const exited = new Promise((r) => cli.once('exit', r));
  let browser; for (let i = 0; !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch (e) { if (i > 80) throw new Error(`${e.message}\n${log}`); await new Promise((r) => setTimeout(r, 200)); } }
  let panel; for (let i = 0; i < 50 && !panel; i++) { panel = browser.contexts()[0].pages().find((p) => p.url().endsWith('panel.html')); if (!panel) await new Promise((r) => setTimeout(r, 100)); }
  await panel.waitForSelector('#catalog .pick');
  t.after(async () => { await browser.close().catch(() => {}); cli.kill('SIGTERM'); await exited; });
  const phase = (p, timeout = 60_000) => panel.waitForFunction((x) => document.body.dataset.phase === x, p, { timeout });
  const shot = async (name) => { if (SHOTS) await panel.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  return { panel, phase, shot, exited, kill: (signal) => cli.kill(signal), /** 一時停止のキーの、登録（+）と解除（-）の履歴。macOS のほかでは Ctrl も付くが、同じ形にそろえる */ keys: () => readFile(keyFile, 'utf8').then((k) => k.replaceAll('Control+Alt+Space', 'Alt+Space')).catch(() => ''), pressKey: () => panel.evaluate(() => { document.title = 'test:key'; document.title = ''; }), errors: () => readFile(file, 'utf8').catch(() => ''), log: () => log, text: (id) => panel.textContent(`#${id}`) };
}
