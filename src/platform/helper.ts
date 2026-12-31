import { spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import type { UiNode } from '../surfaces/tree.js';
import { AbortError, CheckError, delay, messageOf } from '../core/errors.js';
import { OS, run } from './os.js';
import { Rpc } from './rpc.js';
import { buildTool, NATIVE } from './tools.js';

/** PC のアプリの、OS が描く部分（ダイアログ・メニュー・ウィンドウ）の操作役。どの OS でも、同じ命令に答えます */
export interface Helper {
  call<T = any>(op: string, args?: object): Promise<T>;
  /** メニューバーから、名前をたどって選びます */
  menu(pid: number, names: string[]): Promise<void>;
  readonly alive: boolean;
  close(): void;
}
/** 操作役が、この画面でできること */
export interface Abilities { /** 本物のマウスとキーボードを使え、ウィンドウの位置が分かるか */ x11: boolean; x11Error: string; /** XWayland のない sway で、同じことができるか */ wayland?: boolean; /** 部品を読めるか */ atspi: boolean; atspiError: string; /** ウィンドウの管理役が動いているか */ managed: boolean }

const NO_POINTER = 'この画面では、本物のマウスとキーボードを使えません（XWayland が動いていないため）。X11 か、XWayland のある画面で実行するか、項目の skipOn に、実行先の名前を書いてください';
/** メニューの名前から、飾りを除く。Windows と Linux では、選ぶためのキーの印や、割り当てたキーの表記が付く */
export const menuName = (s: string) => s.split('\t')[0].replace(/[（(]&?[A-Za-z0-9][)）](?=[….]*\s*$)/, '').replace(/[&_](?=\S)/g, '').replace(/[….]+\s*$/, '').trim();

/** Linux と Windows の操作役。macOS のものは mac-helper.ts */
export class AgentHelper implements Helper {
  abilities: Abilities = { x11: true, x11Error: '', atspi: true, atspiError: '', managed: true };
  private constructor(private child: ChildProcess, private rpc: Rpc) {}
  static async start(dir: string, env: Record<string, string> = {}): Promise<AgentHelper> {
    const [command, args] = OS === 'windows' ? [await windowsHelper(dir), []] : ['python3', ['-B', path.join(NATIVE, 'linux', 'helper.py')]];
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); let missing = false; child.once('error', () => { missing = true; });
    // 画面を読むだけに使い続けることがある。これがあるために、コマンドが終わらなくなるのを防ぐ
    child.unref(); for (const s of [child.stdin, child.stdout]) (s as any).unref?.();
    const helper = new AgentHelper(child, new Rpc(child.stdout!, child.stdin!));
    const can = await helper.rpc.call<Abilities | boolean>('trusted', {}, 20_000).catch((e) => { helper.close(); throw missing ? new AbortError('Python 3 がないため、画面の操作役を動かせません', LINUX_HINTS, 'preflight') : e; });
    if (typeof can === 'object') helper.abilities = can; return helper;
  }
  call<T = any>(op: string, args: object = {}) {
    // 遅い画面でも、読み終わるまで待つ。アプリが答えないことは、呼んだ側（30 秒）と操作役（35 秒）が先に気づく
    return this.rpc.call<T>(op, args, 40_000).catch((e) => { throw e.message === 'NO_X11' ? new CheckError(NO_POINTER) : e; });
  }
  async menu(pid: number, names: string[]) {
    if (this.abilities.x11) await this.call('activate', { pid });
    const all = (n: UiNode): UiNode[] => [n, ...n.children.flatMap(all)], wide = (n: UiNode) => n.rect[2] > 0 && n.rect[3] > 0;
    const press = async (n: UiNode) => {
      const [x, y, w, h] = n.rect;
      // 人と同じように、見えている項目を本物のマウスで押す。押せない画面では、読み上げの仕組みから選ぶ
      if (this.abilities.x11 && wide(n)) await this.call('tap', { pid, x: x + w / 2, y: y + h / 2 }); else await this.call('action', { pid, path: n.path });
    };
    for (const [depth, name] of names.entries()) {
      const label = `メニュー「${names.slice(0, depth + 1).join(' > ')}」`; let hit: UiNode | undefined;
      for (let i = 0; i < 25 && !hit; i++) {
        const nodes = (await this.call<UiNode[]>('tree', { pid, skipWeb: true, menus: true })).flatMap(all);
        const named = (list: UiNode[]) => list.find((n) => n.role === 'menuitem' && menuName(n.name) === menuName(name) && (depth === 0 || wide(n) || !this.abilities.x11));
        // 1つ目はメニューバーの中、2つ目からは、開いたメニューの中を探す。後に開いたものが、奥の階層
        hit = depth === 0 ? named(nodes.filter((n) => n.role === 'menubar').flatMap(all)) : named(nodes.filter((n) => n.role === 'menu').reverse().flatMap((m) => m.children.flatMap(all)))
          ?? named(nodes.filter((n) => n.role === 'menuitem' && menuName(n.name) === menuName(names[depth - 1])).flatMap((n) => n.children.flatMap(all)));
        if (!hit) await delay(100);
      }
      const shut = async () => { if (depth && this.abilities.x11) for (let i = 0; i < depth; i++) await this.call('key', { pid, key: 'Escape' }).catch(() => {}); };
      if (!hit) { await shut(); throw new CheckError(`${label}が見つかりません`); }
      if (!hit.enabled) { await shut(); throw new CheckError(`${label}は、いまは選べません`); }
      await press(hit);
      await delay(depth === names.length - 1 ? 200 : 700); // 開いたメニューを、人が見られるようにする
    }
  }
  get alive() { return this.rpc.alive; }
  close() {
    if (OS !== 'windows') { this.child.kill(); return; }
    // Windows の kill は、片付けをさせずに終わらせる。押したままのボタンが残らないように、入力を閉じて、自分で終わらせる
    this.child.stdin!.end(); const late = setTimeout(() => this.child.kill(), 2000); late.unref(); this.child.once('exit', () => clearTimeout(late));
  }
}
export const LINUX_HINTS = ['Debian・Ubuntu: sudo apt install python3-gi gir1.2-atspi-2.0 at-spi2-core', 'Fedora: sudo dnf install python3-gobject at-spi2-core', 'Arch: sudo pacman -S python-gobject at-spi2-core'];
/** Windows の操作役の実行ファイル。「run アプリ 引数」で動かすと、アプリを、そこから生まれたものごと止められる形で起動します */
export const windowsHelper = async (dir: string) => path.join(await buildWindows(dir), 'helper.exe');
/** Windows に始めから入っている C# のコンパイラーで、操作役を作ります */
async function buildWindows(dir: string) {
  const root = process.env.SystemRoot ?? 'C:\\Windows'; let base = '';
  for (const d of ['FrameworkArm64', 'Framework64', 'Framework']) { const at = path.join(root, 'Microsoft.NET', d, 'v4.0.30319'); if (!base && await access(path.join(at, 'csc.exe')).then(() => true, () => false)) base = at; }
  if (!base) throw new AbortError('C# のコンパイラー（.NET Framework 4）が見つかりません', ['Windows の機能の有効化または無効化で、.NET Framework 4.8 を有効にしてください'], 'preflight');
  return buildTool(dir, 'windows', base, async (src, out) => {
    const wpf = path.join(base, 'WPF'), refs = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map((n) => `/reference:${path.join(wpf, `${n}.dll`)}`);
    await run(path.join(base, 'csc.exe'), ['/nologo', '/codepage:65001', '/utf8output', '/optimize+', '/target:exe', '/platform:anycpu', `/win32manifest:${path.join(src, 'helper.manifest')}`, `/out:${path.join(out, 'helper.exe')}`, ...refs, '/reference:System.Web.Extensions.dll', '/reference:System.Drawing.dll', path.join(src, 'helper.cs')], { timeout: 120_000, windowsHide: true })
      .catch((e) => { throw Object.assign(new Error(messageOf(e)), { stderr: e.stdout || e.stderr }); });
  });
}
