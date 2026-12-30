import type { Category } from '../types.js';
import type { ItemReport, ItemResult } from '../session.js';

const NAMES: Record<ItemResult, string> = { passed: '成功', failed: '失敗', skipped: '対象外', stopped: '中止' };
const time = (ms: number) => { const s = ms / 1000; return s < 60 ? `${s.toFixed(1)} 秒` : `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`; };
const count = (list: ItemReport[]) => (Object.keys(NAMES) as ItemResult[]).map((k) => [k, list.filter((r) => r.result === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${NAMES[k]} ${n}`).join('・');
/** 結果の数と、かかった時間 */
export const countResults = (reports: ItemReport[]) => `${count(reports)}（${time(reports.reduce((a, r) => a + r.ms, 0))}）`;
/** 実行の終わりに出す、結果の数・カテゴリごとの時間・失敗の一覧 */
export function summarize(reports: ItemReport[], categories: Category[]): string {
  const lines = [`\n結果: ${countResults(reports)}`];
  for (const c of categories) { const list = reports.filter((r) => c.items.some((i) => i.id === r.id)); if (list.length) lines.push(`  ${c.id}  ${c.title}: ${countResults(list)}`); }
  const bad = reports.filter((r) => r.result === 'failed' || (r.result === 'stopped' && r.message)); if (bad.length) lines.push('うまくいかなかった項目:', ...bad.map((r) => `  ${r.id}  ${r.message ?? ''}`));
  const why = reports.filter((r) => r.result === 'skipped' && r.message); if (why.length) lines.push('確かめなかった項目:', ...why.map((r) => `  ${r.id}  ${r.message}`));
  if (reports.length && reports.every((r) => r.result === 'skipped')) lines.push(`1件も動かしていません（すべて対象外）。${why.length ? '上の理由と、' : ''}項番と、実行先（--target・--view）が合っているかを確かめてください`);
  return lines.join('\n');
}
