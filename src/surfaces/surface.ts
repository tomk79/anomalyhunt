import type { Rect, TargetSpec, ViewKind } from '../types.js';

/** 画面の中で見つかった対象。位置は、製品の表示領域の左上を原点とします。 */
export interface Found {
  rect: Rect;
  /** 表示領域の中に収まっているか */
  inView: boolean;
  /** 中心がほかのものに隠れているとき、その説明 */
  coveredBy?: string;
  disabled: boolean;
  value?: string;
}
export type SurfaceTarget = TargetSpec | { any: string };

/**
 * 製品の画面。新しい対象（Electron・Android など）は、これを実装して足します。
 * ウェブに限った考え方（DOM など）は、ここには出しません。
 */
export interface Surface {
  readonly view: ViewKind;
  /** 普段使いのブラウザやデバイスから切り離されているか */
  readonly isolated: boolean;
  /** 権限と準備を確かめます。足りなければ AbortError を投げ、何も変えません。 */
  preflight(): Promise<void>;
  launch(options: { url: string; area: Rect }): Promise<void>;
  open(url: string): Promise<void>;
  back(): Promise<void>;
  reload(): Promise<void>;
  find(target: SurfaceTarget): Promise<Found[]>;
  /** 見えるところまで、動きを付けてスクロールします */
  reveal(target: SurfaceTarget): Promise<void>;
  tap(point: { x: number; y: number }): Promise<void>;
  /** フォーカスのある入力欄を空にします */
  clearFocused(): Promise<void>;
  type(text: string): Promise<void>;
  select(target: SurfaceTarget, optionLabel: string): Promise<void>;
  /** 製品の画面の PNG */
  screenshot(): Promise<Buffer>;
  /** 表示領域の中の位置を、OS の画面上の位置に直します。分からなければ null */
  toScreen(rect: Rect): Promise<Rect | null>;
  /** 項目の始めに、位置の求め方を整え直します */
  recalibrate(): Promise<void>;
  /** この画面が持つ保存データ（Cookie など）だけを消します */
  clearOwnData(): Promise<void>;
  /** 画面が閉じられていないか */
  alive(): Promise<boolean>;
  close(): Promise<void>;
}

export const describeTarget = (t: SurfaceTarget): string => {
  if ('any' in t) return `「${t.any}」`;
  const p: string[] = [];
  if (t.within) p.push(`${describeTarget(t.within)}の中の`);
  if (t.name !== undefined) p.push(`「${t.name}」`);
  if (t.label !== undefined) p.push(`「${t.label}」の入力欄`);
  if (t.text !== undefined) p.push(`「${t.text}」という文字`);
  if (t.testId !== undefined) p.push(`testId=${t.testId}`);
  if (t.css !== undefined) p.push(`css=${t.css}`);
  if (t.role) p.push(`（${t.role}）`);
  if (t.nth !== undefined) p.push(`の${t.nth + 1}番目`);
  return p.join('');
};
