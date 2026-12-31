import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { UiNode } from '../surfaces/tree.js';
import { AbortError, CheckError, delay } from '../core/errors.js';
import type { Helper } from './helper.js';
import { lockedError, permissionHints, screenLocked } from './mac.js';
import { run } from './os.js';
import { Rpc } from './rpc.js';
import { buildTool } from './tools.js';

/** macOS のアプリの、OS が描く部分（ダイアログ・メニュー・ウィンドウ）の操作役 */
export class MacHelper implements Helper {
  private constructor(private child: ChildProcess, private rpc: Rpc) {}
  /** why は、権限がないときに伝える、要る理由です */
  static async open(projectDir: string, why = 'アプリのダイアログやメニューを読み、押すため'): Promise<MacHelper> {
    const swift = (await run('xcrun', ['swiftc', '--version']).catch(() => { throw new AbortError('Swift のコンパイラーがありません', ['次のコマンドで、開発ツールを入れてください: xcode-select --install'], 'preflight'); })).stdout;
    const dir = await buildTool(projectDir, 'macos', swift, async (src, out) => { await run('xcrun', ['swiftc', '-O', path.join(src, 'helper.swift'), '-o', path.join(out, 'helper')], { timeout: 120_000 }); });
    const child = spawn(path.join(dir, 'helper'), { stdio: ['pipe', 'pipe', 'ignore'] });
    const helper = new MacHelper(child, new Rpc(child.stdout!, child.stdin!));
    if (!await helper.rpc.call('trusted')) { helper.close(); throw new AbortError(`「アクセシビリティ」の権限が必要です（${why}）`, permissionHints('accessibility'), 'preflight'); }
    if (await screenLocked()) { helper.close(); throw lockedError(); }
    return helper;
  }
  call<T = any>(op: string, args: object = {}) { return this.rpc.call<T>(op, args, 15_000).catch((e) => { throw e.message === 'LOCKED' ? lockedError() : e; }); }
  /** メニューバーから、名前をたどって選びます */
  async menu(pid: number, names: string[]) {
    const labels = (n: UiNode) => n.name.replace(/[….]+$/, '').trim(); const want = (s: string) => s.replace(/[….]+$/, '').trim();
    await this.call('activate', { pid }); let opened: UiNode | undefined;
    for (const [depth, name] of names.entries()) {
      let hit: UiNode | undefined;
      for (let i = 0; i < 25; i++) {
        const bar = (await this.call<UiNode[]>('tree', { pid, menus: true })).find((r) => r.role === 'menubar');
        let level = bar?.children ?? [];
        for (const up of names.slice(0, depth)) level = level.find((n) => labels(n) === want(up))?.children.flatMap((m) => m.role === 'menu' ? m.children : [m]) ?? [];
        hit = level.find((n) => labels(n) === want(name));
        // メニューバーに並ぶ前は、大きさがない。その間に押しても開かない
        if (hit && (depth || hit.rect[2] > 0)) break;
        // 手前に出た直後などは、押しても上の階層が開かないことがある。開いていないと分かったときだけ、押し直す
        if (opened && !level.length && i % 8 === 7) await this.call('action', { pid, path: opened.path }).catch(() => {});
        await delay(100);
      }
      if (!hit) { await this.call('key', { pid, key: 'Escape' }).catch(() => {}); throw new CheckError(`メニュー「${names.slice(0, depth + 1).join(' > ')}」が見つかりません`); }
      if (!hit.enabled) { await this.call('key', { pid, key: 'Escape' }).catch(() => {}); throw new CheckError(`メニュー「${names.slice(0, depth + 1).join(' > ')}」は、いまは選べません`); }
      await this.call('action', { pid, path: hit.path }); opened = hit;
      await delay(depth === names.length - 1 ? 200 : 700); // 開いたメニューを、人が見られるようにする
    }
  }
  get alive() { return this.rpc.alive; }
  close() { this.child.kill(); }
}
