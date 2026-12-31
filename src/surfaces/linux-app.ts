import { spawn, type ChildProcess } from 'node:child_process';
import { readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { LinuxAppTarget, Rect } from '../types.js';
import { AbortError, CheckError, delay } from '../core/errors.js';
import { assertExecutable, bareName } from '../platform/bundle.js';
import { canPoint, shoot } from '../platform/desktop.js';
import { AgentHelper } from '../platform/helper.js';
import { homeEnv, linuxDisplayEnv } from '../platform/home.js';
import { killGroup } from '../platform/os.js';
import { dataRoots, placesOf, snapshot } from '../platform/snapshot.js';
import { DesktopAppSurface } from './desktop-app.js';
import type { Found, Step, SurfaceTarget } from './surface.js';
import type { TreeFound } from './tree.js';

/** ツールキットが、どのアプリからも開く共用のもの */
const SHARED = /\/(mesa_shader_cache[^/]*|fontconfig|dconf|nvidia|radv[^/]*|ibus|pulse|glib-2\.0|gvfs[^/]*)\//;
/**
 * Linux のアプリ（Tauri・GTK・Qt など）。Wayland の画面でも、XWayland の上で動かし、本物のマウスとキーボードで操作します。
 * XWayland がないか、実行先に wayland: true があれば、Wayland に直に出します。sway では、本物のマウスとキーボードを使えます（plain）。ほかの画面では、読み上げの仕組みだけで操作します（direct）。
 */
export class LinuxAppSurface extends DesktopAppSurface<LinuxAppTarget> {
  readonly view = 'linux-app';
  protected readonly title = 'Linux のアプリ';
  protected readonly separate = ['アプリの識別子（Tauri の identifier など）が、実行ファイルの名前と違うときは、実行先の identifier に書いてください', 'Flatpak と Snap のアプリは、保存先を分けられません。テスト用には、包む前の実行ファイルか AppImage を指定してください'];
  /** 本物のマウスを使わず、位置も分からないまま動かすか */
  private direct = false; private last?: number[];
  /** Wayland に直に出していて、本物のマウスを使えるか */
  private plain = false;

  override async preflight() {
    if (!this.target.wayland && await canPoint(this.dir)) return super.preflight();
    if (!process.env.WAYLAND_DISPLAY) throw new AbortError('画面がありません（環境変数 DISPLAY も WAYLAND_DISPLAY もありません）', ['デスクトップにサインインした端末から実行してください'], 'preflight');
    (await this.openHelper()).close();
  }
  protected override async openHelper() {
    if (!this.target.wayland && await canPoint(this.dir)) { this.direct = this.plain = false; return super.openHelper(); }
    const helper = await AgentHelper.start(this.dir, { DISPLAY: '' }); this.plain = !!helper.abilities.wayland; this.direct = !this.plain;
    if (!helper.abilities.atspi) { helper.close(); throw new AbortError('読み上げの仕組み（AT-SPI）を使えません', [helper.abilities.atspiError], 'preflight'); } return helper;
  }
  protected async locate() {
    const exe = path.resolve(this.dir, this.target.path); await assertExecutable(exe);
    if (/^#!.*\b(flatpak|snap)\b/m.test((await readFile(exe).catch(() => Buffer.alloc(0))).toString('latin1', 0, 500))) throw new AbortError('Flatpak と Snap のアプリは、普段のデータと保存先を分けられないため、中止しました', [this.separate[1]], 'safety');
    return { exe, names: [...new Set([...[this.target.identifier ?? []].flat(), bareName(exe)])] };
  }
  protected async surroundings(home: string) { return { ...linuxDisplayEnv(!this.direct && !this.plain), ...this.target.env, ...this.launchOptions?.env, ...await homeEnv(home) }; }
  /** AppImage のように、別のプロセスを動かすものもあるので、まとめて止められるようにする */
  protected override run(exe: string, args: string[], env: Record<string, string>): ChildProcess { return spawn(exe, args, { cwd: this.dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
  protected override async finish(c: ChildProcess) { await killGroup(c, 3000); }
  /** 親が先に終わると、残ったものは、起動のときに作ったまとまりの番号でだけ分かる */
  protected override async stopRest(c: ChildProcess) {
    const left = async () => { for (const d of await readdir('/proc')) if (/^\d+$/.test(d)) { const [state, , group] = (await readFile(`/proc/${d}/stat`, 'utf8').catch(() => '')).replace(/^.*\) /s, '').split(' '); if (Number(group) === c.pid && !/[ZX]/.test(state)) return true; } return false; };
    if (!await left()) return true; await killGroup(c, 3000);
    for (let i = 0; i < 30; i++) { if (!await left()) return true; await delay(100); } return false;
  }
  protected async opened(names: string[]) {
    const { family, open } = await openFiles(this.child!.pid!); if (!family) throw new Error('アプリが開いているファイルを確かめられません');
    // 開いているファイルは、リンクをたどった先の場所で分かる。比べる側も、たどった先にそろえる
    const real = (p: string) => realpath(p).catch(() => p), both = async (all: string[]) => [...new Set((await Promise.all(all.map(async (p) => [p, await real(p)]))).flat())], roots = await both(dataRoots()), places = await placesOf(names), own = await both(places), home = `${await real(this.folder.dir)}/`;
    // 中のファイルが、別の場所へのリンクのこともある。名前ではなく、同じファイルかどうかでも比べる
    const usual = await snapshot(places); if (!usual) throw new Error('普段のデータのファイルが多すぎて、開いていないかを確かめられません');
    const id = (p: string) => stat(p, { bigint: true }).then((s) => `${s.dev} ${s.ino}`, () => ''), same = new Set((await inParts([...usual.keys()], id)).filter(Boolean));
    return open.find(({ file, writing, id }) => !file.startsWith(home) && (same.has(id) || own.some((p) => file === p || file.startsWith(`${p}/`)) || (writing && !SHARED.test(file) && roots.some((r) => file.startsWith(`${r}/`)))))?.file;
  }

  protected override async appeared() { return this.direct ? this.tree().then((r) => r.some((x) => x.children.length), () => false) : super.appeared(); }
  protected override async settleWindow() { if (!this.direct) await super.settleWindow(); }
  override async tap(p: { x: number; y: number }, signal?: AbortSignal, found?: Found) {
    const path = (found as TreeFound | undefined)?.node?.path;
    if (!this.direct) {
      const r = found?.rect, at = path && r ? await this.ask<number[] | null>('spot', { path, rect: [r.x, r.y, r.width, r.height] }).catch(() => null) : null;
      return super.tap(at ? { x: at[0], y: at[1] } : p, signal);
    }
    this.notYet(signal); if (!path) throw new CheckError('押す対象が分かりません'); this.last = path; await this.ask('action', { path });
  }
  override async type(text: string) { await this.ask('type', { text, path: this.last }); }
  override async clearFocused(found?: Found) { if (!this.direct) return super.clearFocused(found); await this.ask('clear', { path: this.last }); }
  override async front() { if (!this.direct) await super.front(); }
  /** WebKitGTK は、横に送れる区画などを、部品として伝えないことがある。その場所に本当に映っているかを尋ねる */
  protected override async seen(found: TreeFound[]) {
    const all = await super.seen(found), [f] = all; if (this.direct || all.length !== 1 || !f.inView || f.coveredBy || !f.node.path) return all;
    const { x, y, width, height } = f.rect, shown = await this.ask<boolean>('shown', { x: x + width / 2, y: y + height / 2, path: f.node.path, loose: true });
    return shown ? all : [{ ...f, inView: false, offscreen: true }];
  }
  override async reveal(target: SurfaceTarget, step?: Step) {
    if (!this.direct) {
      await super.reveal(target, step); const [f] = await this.find(target); if (!f || f.inView || f.coveredBy || !f.node.path) return;
      // どの区画を送ればよいか分からないときは、アプリに頼む
      await step?.(); await this.ask('reveal', { path: f.node.path }).catch(() => {}); await delay(250); return;
    }
    await step?.(); const [f] = await this.find(target); if (f && !f.inView && f.node.path) { await this.ask('reveal', { path: f.node.path }); await delay(250); }
  }
  /** Wayland では、アプリの外から、ウィンドウの位置を知る方法がない。枠は出さない */
  override async toScreen(rect: Rect) { return this.direct || this.plain ? null : super.toScreen(rect); }
  override async screenshot() { if (this.direct) throw new Error('この画面（XWayland のない Wayland）では、アプリの画面を撮影できません'); if (!this.plain) return super.screenshot(); const [w] = await this.ask<{ id: number }[]>('windows'); if (!w) throw new Error('アプリのウィンドウがありません'); return shoot(this.helper!, w.id); }
}

/** アプリと、その下で動くプロセスが、いま開いているファイル */
/** 一度にたくさん開かないように、少しずつ調べる */
async function inParts<T, R>(all: T[], f: (x: T) => Promise<R>) { const out: R[] = []; for (let i = 0; i < all.length; i += 200) out.push(...await Promise.all(all.slice(i, i + 200).map(f))); return out; }
async function openFiles(root: number) {
  const parents = new Map<number, number>();
  for (const d of await readdir('/proc')) if (/^\d+$/.test(d)) { const s = await readFile(`/proc/${d}/stat`, 'utf8').catch(() => ''); if (s) parents.set(Number(d), Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1])); }
  const mine = new Set([root]); for (let n = 0; n !== mine.size;) { n = mine.size; for (const [p, up] of parents) if (mine.has(up)) mine.add(p); }
  const open: { file: string; writing: boolean; id: string }[] = []; let family = 0;
  for (const p of mine) {
    const fds = await readdir(`/proc/${p}/fd`).catch(() => null); if (!fds) continue; family++;
    for (const n of fds) {
      const file = await readlink(`/proc/${p}/fd/${n}`).catch(() => ''); if (!file.startsWith('/')) continue;
      const flags = (await readFile(`/proc/${p}/fdinfo/${n}`, 'utf8').catch(() => '')).match(/^flags:\s*(\d+)/m)?.[1]; const s = await stat(`/proc/${p}/fd/${n}`, { bigint: true }).catch(() => null);
      open.push({ id: s ? `${s.dev} ${s.ino}` : '', file: file.replace(/ \(deleted\)$/, ''), writing: !!flags && (parseInt(flags, 8) & 3) !== 0 });
    }
  }
  return { family, open };
}
