import type { Rect } from '../types.js';

/** すべてが、その範囲の中に見えているか */
export const within = (b: Rect, r: Rect) => b.width <= r.width + 1 && b.height <= r.height + 1 && !fitInto(b, r);

/**
 * ウィンドウを、作業領域（操作パネルを除いた画面）に収めるための、新しい左上の位置。
 * 収まっていれば null を返し、動かしません。アプリが中央に置いたり、前の位置に戻したりした結果を、できるだけ残すためです。
 * はみ出していれば、はみ出した向きだけ、いちばん近い位置まで寄せます。領域より大きい向きは、領域の端に合わせます。
 */
export function fitInto(b: Rect, area: Rect): { x: number; y: number } | null {
  const along = (at: number, size: number, from: number, room: number) => size > room ? from : Math.min(Math.max(at, from), from + room - size);
  const x = Math.round(along(b.x, b.width, area.x, area.width)), y = Math.round(along(b.y, b.height, area.y, area.height));
  // 端数の丸めで、1 ずれることがある
  return Math.abs(x - b.x) <= 1 && Math.abs(y - b.y) <= 1 ? null : { x, y };
}
