import { spawn, type ChildProcess } from 'node:child_process';
import { connect } from 'node:net';
import type { AppLaunch, ServiceMode } from '../types.js';
import { AbortError, StopError, delay } from './errors.js';

const listening = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = connect({ host, port, timeout: 1000 });
  s.once('connect', () => { s.destroy(); resolve(true); });
  for (const e of ['error', 'timeout']) s.once(e, () => { s.destroy(); resolve(false); });
});

/** 利用者のアプリ。必ずこのライブラリが起動し、終わったら自分が起動したものだけを止めます。 */
export class AppProcess {
  private child?: ChildProcess;
  private log = '';
  constructor(private launchOptions: AppLaunch, private cwd: string, private env: Record<string, string>) {}

  async start() {
    const url = new URL(this.launchOptions.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new AbortError(`アプリの URL は、この Mac のものだけを使えます: ${url.href}`, ['app.url を 127.0.0.1 か localhost にしてください'], 'safety');
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (await listening('127.0.0.1', port) || await listening('::1', port)) {
      throw new AbortError(`ポート ${port} がすでに使われているため、中止しました（普段の開発サーバーにつなぐのを防ぐため）`, ['普段の開発用とは別のポートを、テスト専用に割り当ててください', `使っているものの確認: lsof -nP -iTCP:${port} -sTCP:LISTEN`], 'safety');
    }
    this.child = spawn(this.launchOptions.command, { shell: true, detached: true, cwd: this.cwd, env: { ...process.env, ...this.launchOptions.env, ...this.env, ANOMALYHUNT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [this.child.stdout!, this.child.stderr!]) s.on('data', (d) => { this.log = (this.log + d).slice(-4000); });
    let failed: Error | undefined; this.child.once('error', (e) => { failed = e; });
    const deadline = Date.now() + (this.launchOptions.timeout ?? 60_000);
    for (;;) {
      if (failed || !this.running) throw new AbortError('アプリが起動せずに終わりました', [`コマンド: ${this.launchOptions.command}`, `フォルダ: ${this.cwd}`, failed?.message ?? '', this.log.trim()]);
      if (await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' }).then(() => true, () => false)) return;
      if (Date.now() > deadline) { await this.stop(); throw new AbortError(`アプリが時間内に ${url.href} で応答しませんでした`, [this.log.trim()]); }
      await delay(200);
    }
  }
  get running() { return !!this.child && this.child.exitCode === null && this.child.signalCode === null; }
  async stop() {
    const child = this.child; if (!child?.pid) return;
    this.child = undefined;
    // 起動時に分けたプロセスのまとまりごと止める（npm run の下のサーバーも含む）
    const kill = (sig: NodeJS.Signals | 0) => { try { process.kill(-child.pid!, sig); return true; } catch { return false; } };
    kill('SIGTERM');
    for (let i = 0; i < 30 && kill(0); i++) await delay(100);
    kill('SIGKILL');
  }
}

/** アプリをビルドします。止められたら、始めたビルドも止めます。 */
export async function runBuild(command: string, cwd: string, env: Record<string, string>, stopping: () => boolean) {
  const child = spawn(command, { shell: true, detached: true, cwd, env: { ...process.env, ...env, ANOMALYHUNT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', failed = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log = (log + d).slice(-4000); }); child.once('error', (e) => { failed = e.message; });
  const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* 終わっている */ } };
  for (const until = Date.now() + 1_800_000; child.exitCode === null && child.signalCode === null && !failed; await delay(200)) {
    if (stopping()) { kill(); throw new StopError(); }
    if (Date.now() > until) { kill(); throw new AbortError('アプリのビルドが、30分以内に終わりませんでした', [`コマンド: ${command}`]); }
  }
  if (failed || child.exitCode !== 0) throw new AbortError('アプリのビルドに失敗しました', [`コマンド: ${command}`, failed, log.trim().split('\n').slice(-12).join('\n')]);
}

export async function startServices(services: Record<string, Record<string, ServiceMode>>, chosen: Record<string, string>) {
  const env: Record<string, string> = {}; const stops: (() => Promise<void> | void)[] = [];
  const stop = async () => { for (const s of stops.splice(0).reverse()) await Promise.resolve().then(s).catch(() => {}); };
  try {
    for (const [name, modes] of Object.entries(services)) {
      const mode = modes[chosen[name]]; if (!mode) throw new AbortError(`外部サービス ${name} に「${chosen[name]}」はありません`, [`選べるもの: ${Object.keys(modes).join(', ')}`]);
      Object.assign(env, mode.env);
      const started = await mode.start?.();
      if (started?.stop) stops.push(started.stop);
      Object.assign(env, started?.env);
    }
  } catch (e) { await stop(); throw e; }
  return { env, stop };
}
