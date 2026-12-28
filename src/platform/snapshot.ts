import { lstat, readdir, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const LIMIT = 50_000;
/** `~/Library` の中で、アプリのデータが置かれる場所 */
export const LIBRARY = ['Application Support', 'WebKit', 'Caches', 'HTTPStorages', 'Containers', 'Preferences', 'Saved Application State'];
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
  private before?: Map<string, string>;
  /** names は、保存場所のフォルダやファイルの名前になりうるもの（識別子とアプリの名前） */
  constructor(private names: string[]) {}
  private async now(own = this.names) {
    const names = [...new Set(own.flatMap((n) => [n, `${n}.plist`, `${n}.binarycookies`, `${n}.savedState`]))];
    const all = await snapshot(LIBRARY.flatMap((l) => names.map((n) => path.join(os.homedir(), 'Library', l, n)))).catch((e) => { throw new Error(`普段のデータの場所を読めません（${e.message}）`); });
    if (!all) throw new Error('普段のデータのファイルが多すぎて、書き換わっていないかを確かめられません'); return all;
  }
  /** 最初の1回だけ控えます */
  async remember() { this.before ??= await this.now(); }
  /** 起動して分かった名前も見張ります。その場所は、いまの状態と比べます */
  async add(names: string[]) {
    const more = [...new Set(names)].filter((n) => n && !this.names.includes(n)); if (!more.length || !this.before) return;
    for (const [k, v] of await this.now(more)) if (!this.before.has(k)) this.before.set(k, v); this.names = [...this.names, ...more];
  }
  /** 控えてから変わったもの。なければ undefined */
  async touched(): Promise<string | undefined> { return this.before && changed(this.before, await this.now()); }
}
