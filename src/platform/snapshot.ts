import { lstat, readdir, realpath } from 'node:fs/promises';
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
