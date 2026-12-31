import { lstat, readdir, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { messageOf } from '../core/errors.js';
import { OS, run, type OsName } from './os.js';

const LIMIT = 50_000;
/** `~/Library` の中で、アプリのデータが置かれる場所 */
export const LIBRARY = ['Application Support', 'WebKit', 'Caches', 'HTTPStorages', 'Containers', 'Preferences', 'Saved Application State'];
/** アプリのデータが置かれる場所。macOS だけは、この下の決まった場所を見る */
export function dataRoots(from: OsName = OS, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  if (from === 'macos') return LIBRARY.map((l) => path.join(home, 'Library', l));
  if (from === 'windows') { const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'); return [env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), local, path.join(path.dirname(local), 'LocalLow')]; }
  return [env.XDG_CONFIG_HOME || path.join(home, '.config'), env.XDG_DATA_HOME || path.join(home, '.local', 'share'), env.XDG_STATE_HOME || path.join(home, '.local', 'state'), env.XDG_CACHE_HOME || path.join(home, '.cache')];
}
/** 環境変数からは分からず、OS に尋ねて分かった場所 */
const told = new Set<string>();
/** 見張る場所を足します。控えを取る前に呼びます */
export const watchAlso = (root: string) => { told.add(root); };
const allRoots = () => [...new Set([...dataRoots(), ...told])];
/** その名前のアプリが、普段のデータを置きうる場所 */
export function usualPlaces(names: string[], from: OsName = OS, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const all = [...new Set(from === 'macos' ? names.flatMap((n) => [n, `${n}.plist`, `${n}.binarycookies`, `${n}.savedState`]) : names.flatMap((n) => [n, n.toLowerCase()]))];
  return [...dataRoots(from, home, env).flatMap((r) => all.map((n) => path.join(r, n))), ...(from === 'linux' ? all.map((n) => path.join(home, `.${n}`)) : [])];
}
/** いま普段のデータがある場所と、置きうる場所。会社名のフォルダの中に、製品名のフォルダを作るアプリもある */
export async function placesOf(names: string[]): Promise<string[]> {
  const places = [...new Set([...usualPlaces(names), ...[...told].flatMap((r) => names.flatMap((n) => [path.join(r, n), path.join(r, n.toLowerCase())]))])]; if (OS === 'macos') return places;
  const own = new Set(names.map((n) => n.toLowerCase()));
  for (const r of allRoots()) for (const e of await readdir(r, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !own.has(e.name.toLowerCase()))
    for (const n of await readdir(path.join(r, e.name)).catch(() => [])) if (own.has(n.toLowerCase())) places.push(path.join(r, e.name, n));
  return places;
}
/** デスクトップの仕組みや、ほかのアプリと共用のもの。テスト中のアプリと関わりなく書き換わる。Firefox は、開いていなくても、裏の処理が自分のフォルダ（Mozilla）を作る。名前を見張るアプリのものは、これとは別に確かめる */
const SHARED = /^(Mozilla|mesa_shader_cache.*|fontconfig|dconf|ibus|fcitx5?|pulse|gtk-[234]\.0|glib-2\.0|gvfs.*|at-spi.*|nvidia|radv.*|tracker3?|gnome-.*|keyrings|recently-used.*|pki|libsecret|xdg-desktop-portal.*|Temp|CrashDumps|Microsoft|Packages|D3DSCache|NVIDIA.*|AMD|Intel|ConnectedDevicesPlatform)$/i;
/** 見張る名前が合っているとは限らない。起動の後に増えたフォルダは、アプリが普段の場所に作ったものかもしれない */
async function folders(): Promise<Set<string>> {
  const out = new Set<string>(); if (OS === 'macos') return out;
  for (const r of allRoots()) for (const e of await readdir(r, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !SHARED.test(e.name)) out.add(path.join(r, e.name));
  return out;
}
/** Windows のアプリが設定を書く、レジストリの中身 */
async function registry(names: string[]): Promise<[string, string][]> {
  if (OS !== 'windows') return [];
  // 読めなかったことを、「ない」とはみなさない。あるかどうかは、上の階層の一覧で見分ける
  const { stdout } = await run('reg', ['query', 'HKCU\\Software'], { windowsHide: true, maxBuffer: 32 << 20 }), there = new Set(stdout.split(/\r?\n/).map((l) => l.trim().split('\\').pop()!.toLowerCase()));
  return Promise.all([...new Set(names)].map(async (n) => { const key = `HKCU\\Software\\${n}`; const text = there.has(n.toLowerCase()) ? await run('reg', ['query', key, '/s'], { windowsHide: true, maxBuffer: 256 << 20 }).then((r) => r.stdout, (e) => { throw new Error(`レジストリの ${key} を読めません（${messageOf(e).split('\n')[0]}）`); }) : ''; return [key, text && createHash('sha256').update(text).digest('hex')] as [string, string]; }));
}
/** サンドボックスの中から「書類」や「フォント」など、普段の場所の同じ名前のフォルダへ OS が張ったリンク。アプリのデータではないので、たどらない */
async function madeByOS(link: string, to: string) {
  const m = link.match(/^(.*)\/Library\/Containers\/[^/]+\/Data\/(.+)$/); if (!m || m[2] === 'Library' || new RegExp(`^Library/(${LIBRARY.join('|')})(/|$)`).test(m[2])) return false;
  return await realpath(path.join(m[1], m[2])).catch(() => null) === to;
}
/** 中身まで含めた、いまの状態。フォルダの時刻は、中のファイルを上書きしても変わらないので、1つずつ見る。多すぎるときは null */
export async function snapshot(places: string[]): Promise<Map<string, string> | null> {
  const out = new Map<string, string>(); let queue = places; const seen = new Set<string>();
  while (queue.length) {
    const next: string[] = [];
    for (const p of queue) {
      const s = await lstat(p, { bigint: true }).catch((e) => { if (e.code === 'ENOENT') return null; throw e; }); if (!s) continue;
      out.set(p, `${s.ino} ${s.size} ${s.mtimeNs}`); if (out.size > LIMIT) return null;
      if (s.isSymbolicLink()) {
        // 別の場所へ移してリンクを張っていることがあるので、先も見る
        const to = await realpath(p).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
        if (to && !await madeByOS(p, to)) next.push(to);
        continue;
      }
      // 同じ場所へ戻るリンクで、終わらなくなるのを防ぐ
      if (seen.has(`${s.dev} ${s.ino}`)) continue; seen.add(`${s.dev} ${s.ino}`);
      if (s.isDirectory()) for (const n of await readdir(p).catch((e) => { if (e.code === 'ENOENT') return []; throw e; })) next.push(path.join(p, n));
    }
    queue = next;
  }
  return out;
}
/** 増えたか、消えたか、書き換わったもの。なければ undefined */
export function changed(before: Map<string, string>, now: Map<string, string>): string | undefined {
  // 親のフォルダより、中のファイルのほうが手がかりになる
  return [...new Set([...before.keys(), ...now.keys()])].filter((p) => before.get(p) !== now.get(p)).sort((a, b) => b.length - a.length)[0];
}

/** 普段のデータの場所を見張ります。比べる相手は、最初の起動の前の状態です */
export class UsualData {
  private before?: Map<string, string>; private known = new Set<string>();
  /** names は、保存場所のフォルダやファイルの名前になりうるもの（識別子とアプリの名前） */
  constructor(private names: string[]) {}
  private async now(own = this.names) {
    const all = await placesOf(own).then(snapshot).catch((e) => { throw new Error(`普段のデータの場所を読めません（${e.message}）`); });
    if (!all) throw new Error('普段のデータのファイルが多すぎて、書き換わっていないかを確かめられません');
    for (const [k, v] of await registry(own)) if (v) all.set(k, v); return all;
  }
  /** 最初の1回だけ控えます */
  async remember() { if (this.before) return; this.known = await folders(); this.before = await this.now(); }
  /** 起動して分かった名前も見張ります。その場所は、いまの状態と比べます */
  async add(names: string[]) {
    const more = [...new Set(names)].filter((n) => n && !this.names.includes(n)); if (!more.length || !this.before) return;
    for (const [k, v] of await this.now(more)) if (!this.before.has(k)) this.before.set(k, v); this.names = [...this.names, ...more];
  }
  /** 控えてから変わったもの。なければ undefined */
  async touched(): Promise<string | undefined> { return this.before && (changed(this.before, await this.now()) ?? [...await folders()].find((f) => !this.known.has(f))); }
}
