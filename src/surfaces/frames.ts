import { CheckError } from '../core/errors.js';
import type { SurfaceTarget } from './surface.js';

/** 対象から frame を取り出し、残りの指し方と分けます */
export function split(target: SurfaceTarget | undefined): { names?: string[]; rest?: SurfaceTarget } {
  let names: string[] | undefined;
  const strip = (t: any): any => { if (!t || typeof t !== 'object') return t; const { frame, within, ...rest } = t; if (frame !== undefined) names ??= [frame].flat(); return within ? { ...rest, within: strip(within) } : rest; };
  const rest = strip(target); return { names, rest };
}
/** 名前が同じものを、URL の一部が合うものより優先し、1つに決めます。なければ undefined */
export function pick<T extends { same: boolean }>(hits: T[], name: string): T | undefined {
  const best = hits.some((h) => h.same) ? hits.filter((h) => h.same) : hits;
  if (best.length > 1) throw new CheckError(`「${name}」に当たる iframe が ${best.length} 個あり、どれを指すか決められません`);
  return best[0];
}
/** ページの中で動かす関数。iframe の中の位置と見え方を、その iframe を置いたページでのものに直します */
export function offsetIn(e: any, r: { x: number; y: number; width: number; height: number }) {
  const b = e.getBoundingClientRect(), s = getComputedStyle(e); const x = b.x + e.clientLeft + parseFloat(s.paddingLeft), y = b.y + e.clientTop + parseFloat(s.paddingTop);
  const cx = x + r.x + r.width / 2, cy = y + r.y + r.height / 2; const out = cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight;
  const root = e.getRootNode(), top = root.elementFromPoint(cx, cy);
  const over = !out && top !== e; const hidden = over && !root.elementsFromPoint(cx, cy).includes(e);
  return { x, y, out: out || hidden, whole: x + r.x >= -1 && y + r.y >= -1 && x + r.x + r.width <= innerWidth + 1 && y + r.y + r.height <= innerHeight + 1, over: over && top ? `<${top.tagName.toLowerCase()}>` : undefined };
}
/** 上の答えを、見つけた対象に重ねます */
export function lifted<T extends { rect: { x: number; y: number; width: number; height: number }; inView: boolean; offscreen?: boolean; coveredBy?: string }>(f: T, o: ReturnType<typeof offsetIn>): T {
  return { ...f, rect: { ...f.rect, x: f.rect.x + o.x, y: f.rect.y + o.y }, inView: f.inView && o.whole, offscreen: f.offscreen || o.out, coveredBy: f.coveredBy ?? o.over ?? undefined };
}
