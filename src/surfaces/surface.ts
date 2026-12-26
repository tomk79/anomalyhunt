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
  /** パスワード欄など、値を表示・記録してはいけないもの */
  secret?: boolean;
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
  /** signal が中断されたら、まだ押していなければ、押さずに StopError を投げます */
  tap(point: { x: number; y: number }, signal?: AbortSignal): Promise<void>;
  /** フォーカスのある入力欄を空にします */
  clearFocused(): Promise<void>;
  type(text: string): Promise<void>;
  select(target: SurfaceTarget, optionLabel: string): Promise<void>;
  /** 伏せる値のどれかが、画面に見えているか */
  shows(texts: string[]): Promise<boolean>;
  /** 製品の画面の PNG */
  screenshot(): Promise<Buffer>;
  /** 表示領域の中の位置を、OS の画面上の位置に直します。分からなければ null */
  toScreen(rect: Rect): Promise<Rect | null>;
  /** 項目の終わりに、予想外のもの（ダイアログ・新しいタブ）が残っていれば CheckError を投げ、片付けます */
  settle(): Promise<void>;
  /** 項目の始めに、位置の求め方を整え直します */
  recalibrate(): Promise<void>;
  /** この画面が持つ保存データ（Cookie など）だけを消します */
  clearOwnData(): Promise<void>;
  /** 画面が閉じられていないか */
  alive(): Promise<boolean>;
  close(): Promise<void>;
}

/** 眺める人に見せる呼び名。ここにない役割は「もの」と呼びます */
const ROLE_NAMES: Record<string, string> = { button: 'ボタン', link: 'リンク', textbox: '入力欄', searchbox: '検索欄', checkbox: 'チェック', radio: '選択ボタン', switch: 'スイッチ', combobox: '選択欄', option: '選択肢', tab: 'タブ', menu: 'メニュー', menuitem: 'メニューの項目', heading: '見出し', dialog: '確認の画面', list: '一覧', listitem: '一覧の項目', img: '画像', table: '表', row: '表の行', cell: '表のます', slider: 'つまみ', progressbar: '進み具合' };

export const describeTarget = (t: SurfaceTarget): string => {
  if ('any' in t) return `「${t.any}」`;
  const role = t.role ? ROLE_NAMES[t.role] ?? 'もの' : '';
  let d = t.within ? `${describeTarget(t.within)}の中の` : '';
  if (t.name !== undefined) d += `「${t.name}」${role}`;
  else if (t.label !== undefined) d += `「${t.label}」${role || '欄'}`;
  else if (t.text !== undefined) d += role ? `「${t.text}」のある${role}` : `「${t.text}」という文字`;
  else if (t.testId !== undefined) d += `${role || '部品'}（${t.testId}）`;
  else if (t.css !== undefined) d += `${role || '部品'}（${t.css}）`;
  else d += role;
  return t.nth !== undefined ? `${d}（${t.nth + 1}番目）` : d;
};
