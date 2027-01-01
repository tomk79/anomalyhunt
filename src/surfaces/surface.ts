import type { BrowserOptions, LaunchOptions, Rect, Route, TargetSpec, WindowBounds } from '../types.js';

/** 画面の中で見つかった対象。位置は、製品の表示領域の左上を原点とします。 */
export interface Found {
  rect: Rect;
  /** 表示領域の中に収まっているか */
  inView: boolean;
  /** 押す位置になる中心が、見える範囲の外にあるか。画面より大きいものは、inView が false でも、中心が見えていれば押せる */
  offscreen?: boolean;
  /** 中心がほかのものに隠れているとき、その説明 */
  coveredBy?: string;
  disabled: boolean;
  value?: string;
  /** パスワード欄など、値を表示・記録してはいけないもの */
  secret?: boolean;
  /** 1文字ずつ打てず、値をまとめて入れる欄の種類（date・time・color など） */
  picker?: string;
}
/** アプリそのものを動かす実行先へ渡すもの。url は、開発サーバーを使う場合だけ入ります */
export interface AppStart { url: string; area: Rect; env: Record<string, string>; /** 最初の起動から使う、項目の条件 */ launch?: LaunchOptions; /** 画面を出さずに動かすか */ headless?: boolean; /** ほかのアプリと並べるか。area からはみ出すウィンドウは縮めます */ shared?: boolean }
/** 何度も画面を動かす操作で、動かすたびに呼びます。停止されていれば例外になり、一時停止中は再開まで待ちます。
 * 待ったら true を返します。その間に画面が変わりうるので、読んであった位置は使わずに、読み直してください */
export type Step = () => Promise<boolean>;
export type SurfaceTarget = TargetSpec | { any: string };
export type Point = { x: number; y: number };
/** 貼り付ける中身。ファイルは、読み終えたもの */
export interface Pasted { text?: string; files: { name: string; type: string; base64: string }[] }

/** 文の中の、伏せる値を置き換えます */
export type Mask = (text: string) => string;
/**
 * 製品の画面。新しい対象（Electron・Android など）は、これを実装して足します。
 * ウェブに限った考え方（DOM など）は、ここには出しません。
 */
export interface Surface {
  readonly view: string;
  /** 普段使いのブラウザやデバイスから切り離されているか */
  readonly isolated: boolean;
  /** 権限と準備を確かめます。足りなければ AbortError を投げ、何も変えません。 */
  preflight(headless?: boolean): Promise<void>;
  launch(options: AppStart): Promise<void>;
  // ここから4つは、画面の起動がアプリの起動でもあるもの（ネイティブアプリ）だけが持ちます
  /** 項目の始め。アプリを起動して、最初の画面を開きます */
  begin?(start: string, launch?: LaunchOptions): Promise<void>;
  /** アプリを終了します。保存先を消す前に呼びます */
  halt?(): Promise<void>;
  /** 普段のデータから分かれていることを、動いているアプリで確かめます。確かめられなければ AbortError を投げます */
  verifyIsolation?(): Promise<void>;
  /** まだ部品として現れていないものを、画面を送りながら探します */
  seek?(target: SurfaceTarget, step?: Step): Promise<void>;
  /** アプリの保存場所にしている、テスト専用のフォルダ。持つ実行先だけ */
  readonly appDir?: string;
  /** 製品の画面を置いてよい範囲が変わったとき。次に開くときから使います */
  setArea?(area: Rect, shared: boolean): Promise<void>;
  /** ページを開く前に、項目ごとのブラウザの条件をそろえます。渡さなければ、何もない状態に戻します */
  arrange?(options?: BrowserOptions): Promise<void>;
  // ここからは、できない実行先では持ちません
  restart?(): Promise<void>;
  /** ほかのアプリから、この画面へ操作が移るとき */
  front?(): Promise<void>;
  hover?(point: Point, found?: Found): Promise<void>;
  rightClick?(point: Point, found?: Found): Promise<void>;
  doubleTap?(point: Point, found?: Found): Promise<void>;
  /** 押したまま、点を順に通ります。fast は、払う動き */
  trace?(points: Point[], fast?: boolean): Promise<void>;
  /** target は、位置だけでは iframe の中まで届かない実行先のために渡します */
  attach?(point: Point, files: string[], target?: SurfaceTarget): Promise<void>;
  dropFiles?(point: Point, files: string[], target?: SurfaceTarget): Promise<void>;
  paste?(content: Pasted): Promise<void>;
  /** いまカーソルのある入力欄。なければ null。分からない実行先では持ちません */
  focused?(): Promise<{ secret: boolean } | null>;
  /** いまカーソルのある位置に打つとき、type の代わりに使います。type が中身ごと置き換える実行先だけが持ちます。end は、打ち終えたとき */
  insert?(text: string): Promise<void>;
  insertEnd?(): Promise<void>;
  /** いま開いているページの URL。ページのない実行先では持ちません */
  location?(): Promise<string>;
  /** これから開く新しいタブを待ち受けます。act を動かす前に呼び、終わったら必ず end を呼びます */
  awaitTab?(): Promise<{ /** 開いて、操作できるようになったタブ。まだなら undefined */ tab(): Promise<Surface | undefined>; end(): Promise<void> }>;
  /** これから始まるダウンロードを待ち受けます。使い方は awaitTab と同じです */
  awaitDownload?(): { /** 始まったか */ started(): boolean; /** 届き終えたファイル。一時的な場所のファイルは、読んだら消します */ file(): Promise<{ name: string; bytes: Buffer }>; end(): void };
  /** 画面の裏で起きた、失敗とみなすと決めたこと（例外・5xx）。次の arrange まで覚えておきます */
  trouble?(mask?: Mask): string | undefined;
  /** 条件に合うウィンドウの数を返します。1つなら、それを選びます。渡さなければ、自動に戻します */
  useWindow?(which?: { title?: string; url?: string; nth?: number }): Promise<number>;
  bounds?(): Promise<WindowBounds>;
  setBounds?(bounds: Partial<WindowBounds>): Promise<void>;
  /** 次に開くページのダイアログへの答え */
  answerDialog?(answer: boolean | string): void;
  /** 開いているダイアログがあれば、決めておいた答えで閉じます。こちらから尋ねないと分からない実行先だけが持ちます */
  pollDialog?(): Promise<void>;
  /** 決めておいた答えで閉じたダイアログの文言。確かめたものは、呼んだ側が取り除きます */
  readonly dialogTexts?: string[];
  route?(url: Route['url'], answer: Route['answer']): Promise<void>;
  evaluate?(fn: Function, arg: unknown): Promise<unknown>;
  evaluateMain?(fn: Function, arg: unknown): Promise<unknown>;
  /** 専用の端末の、テスト対象のアプリの外の操作 */
  readonly outside?: Outside;
  longPress?(point: { x: number; y: number }, seconds: number, found?: Found): Promise<void>;
  drag?(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void>;
  key?(key: string, modifiers: string[]): Promise<void>;
  menu?(names: string[]): Promise<void>;
  open(url: string): Promise<void>;
  back(): Promise<void>;
  reload(): Promise<void>;
  find(target: SurfaceTarget): Promise<Found[]>;
  /** 見えるところまで、動きを付けてスクロールします */
  reveal(target: SurfaceTarget, step?: Step): Promise<void>;
  /** signal が中断されたら、まだ押していなければ、押さずに StopError を投げます */
  tap(point: { x: number; y: number }, signal?: AbortSignal, found?: Found): Promise<void>;
  /** フォーカスのある入力欄を空にします */
  /** next は、この後に入れる文字 */
  clearFocused(found?: Found, next?: string): Promise<void>;
  type(text: string): Promise<void>;
  /** picker の欄に、押さずに、値をまとめて入れます（押すと、つまみが動いたり、選ぶ画面が開いたりする）。'ok' のほかは、元のまま */
  setPicker?(target: SurfaceTarget, text: string): Promise<'ok' | 'missing' | 'disabled' | 'readonly' | 'invalid'>;
  setColorScheme?(scheme: 'light' | 'dark'): Promise<void>;
  select(target: SurfaceTarget, optionLabel: string, step?: Step): Promise<void>;
  /** 伏せる値のどれかが、画面に見えているか */
  shows(texts: string[]): Promise<boolean>;
  /** 製品の画面の PNG */
  screenshot(): Promise<Buffer>;
  /** 表示領域の中の位置を、OS の画面上の位置に直します。分からなければ null */
  toScreen(rect: Rect, found?: Found): Promise<Rect | null>;
  /** ウィンドウの位置が分からず、画面に枠を重ねられないときに、代わりに画面の中へ描きます。null で消します */
  highlight?(rect: Rect | null, found?: Found): Promise<void>;
  /** 項目の終わりに、予想外のもの（ダイアログ・新しいタブ）が残っていれば CheckError を投げ、片付けます */
  settle(mask?: Mask): Promise<void>;
  /** 項目の始めに、位置の求め方を整え直します */
  recalibrate(): Promise<void>;
  /** この画面が持つ保存データ（Cookie など）だけを消します */
  clearOwnData(): Promise<void>;
  /** 画面が閉じられていないか */
  alive(): Promise<boolean>;
  /** 普段のデータの場所が書き換わっていれば、AbortError を投げます。アプリが終了した後でも確かめられます */
  untouched?(): Promise<void>;
  /** 人に知らせることがあれば、その文を返します。伏せる値が入りうるので、自分では表示しません */
  close(): Promise<string | void>;
}

export interface Outside {
  home(): Promise<void>;
  /** 省くと、テスト対象のアプリ */
  open(id?: string): Promise<void>;
  /** ほかのアプリかホーム画面（'home'）を読み書きする画面。起動や、データの消去には使えません */
  app(id: string): Surface;
  addFile(file: string): Promise<void>;
  readFile(path: string, group?: string): Promise<Buffer>;
}

/** 眺める人に見せる呼び名。ここにない役割は「もの」と呼びます */
const ROLE_NAMES: Record<string, string> = { button: 'ボタン', link: 'リンク', textbox: '入力欄', searchbox: '検索欄', checkbox: 'チェック', radio: '選択ボタン', switch: 'スイッチ', combobox: '選択欄', option: '選択肢', tab: 'タブ', menu: 'メニュー', menuitem: 'メニューの項目', heading: '見出し', dialog: '確認の画面', list: '一覧', listitem: '一覧の項目', img: '画像', article: '記事', complementary: '補足の欄', region: '区画', navigation: '案内の欄', table: '表', row: '表の行', cell: '表のます', slider: 'つまみ', progressbar: '進み具合' };

export const describeTarget = (t: SurfaceTarget): string => {
  if ('any' in t) return `「${t.any}」`;
  const role = t.role ? ROLE_NAMES[t.role] ?? 'もの' : '';
  let d = `${t.frame !== undefined ? `「${[t.frame].flat().join(' > ')}」の枠の中の` : ''}${t.within ? `${describeTarget(t.within)}の中の` : ''}`;
  if (t.name !== undefined) d += `「${t.name}」${role}`;
  else if (t.label !== undefined) d += `「${t.label}」${role || '欄'}`;
  else if (t.text !== undefined) d += role ? `「${t.text}」のある${role}` : `「${t.text}」という文字`;
  else if (t.testId !== undefined) d += `${role || '部品'}（${t.testId}）`;
  else if (t.css !== undefined) d += `${role || '部品'}（${t.css}）`;
  else d += role;
  return t.nth !== undefined ? `${d}（${t.nth + 1}番目）` : d;
};
