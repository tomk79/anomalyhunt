import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

const LIMIT = 50_000;
/** 中身まで含めた、いまの状態。フォルダの時刻は、中のファイルを上書きしても変わらないので、1つずつ見る。多すぎるときは null */
export async function snapshot(places: string[]): Promise<Map<string, string> | null> {
  const out = new Map<string, string>(); let queue = places;
  while (queue.length) {
    const next: string[] = [];
    for (const p of queue) {
      const s = await lstat(p, { bigint: true }).catch((e) => { if (e.code === 'ENOENT') return null; throw e; }); if (!s) continue;
      out.set(p, `${s.ino} ${s.size} ${s.mtimeNs}`); if (out.size > LIMIT) return null;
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
