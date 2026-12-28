import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { AbortError } from './errors.js';

const ROOT = new URL('../../', import.meta.url);
/** 説明書の話題と、表示するファイル。guide/ に文書を足したら、ここにも足します。 */
export const TOPICS: Record<string, { about: string; files: string[] }> = {
  start: { about: '始め方と、守ること（省略したときはこれ）', files: ['guide/README.md'] },
  targets: { about: '実行先の選び方（Electron・Tauri・Capacitor・React Native・ネイティブを含む）', files: ['guide/targets.md'] },
  scenarios: { about: 'シナリオの書き方、使える操作と判定', files: ['guide/scenarios.md'] },
  coverage: { about: '機能の一覧と対応表', files: ['guide/coverage.md'] },
  storage: { about: 'テスト専用のストレージとリセット', files: ['guide/storage.md'] },
  stubs: { about: '外部サービスの切り替えとスタブ', files: ['guide/stubs.md'] },
  recipes: { about: 'ライブラリにない操作を、自分のプロジェクトで補う手順', files: ['guide/recipes.md'] },
  sample: { about: '動く見本（仕様・設定・シナリオ）。ウェブと Electron', files: ['sample/SPEC.md', 'sample/anomalyhunt.config.mjs', 'sample/scenarios/1-notes.scenario.mjs', 'sample/scenarios/2-settings.scenario.mjs', 'sample/scenarios/3-quote.scenario.mjs', 'sample/electron/SPEC.md', 'sample/electron/anomalyhunt.config.mjs', 'sample/electron/scenarios/1-notes.scenario.mjs'] },
};

/** 説明書の本文。ファイルを開けないエージェントにも届くように、場所ではなく中身を返します。 */
export async function readGuide(topic = 'start'): Promise<string> {
  const t = Object.hasOwn(TOPICS, topic) ? TOPICS[topic] : undefined;
  if (!t) throw new AbortError(`説明書に「${topic}」はありません`, Object.entries(TOPICS).map(([k, v]) => `npx anomalyhunt guide ${k} … ${v.about}`));
  const parts = await Promise.all(t.files.map(async (f) => {
    const url = new URL(f, ROOT);
    return `[ファイル: ${fileURLToPath(url)}]\n\n${(await readFile(url, 'utf8')).trimEnd()}`;
  }));
  return parts.join('\n\n');
}

/** 長い文書を最後まで書き出してから戻ります。途中で読むのをやめられたとき（head など）だけは、失敗とみなしません。 */
export function printAll(text: string, out: NodeJS.WritableStream = process.stdout): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (e?: Error | null) => { if (e && (e as NodeJS.ErrnoException).code !== 'EPIPE') reject(new AbortError(`説明書を表示できませんでした: ${e.message}`)); else resolve(); };
    out.once('error', done); out.write(`${text}\n`, done);
  });
}
