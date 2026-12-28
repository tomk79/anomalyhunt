/** シナリオと設定の型。利用者が書くものは、すべてここにあります。 */

export type ViewKind = 'pc' | 'mobile' | 'ios';
export type AppMode = 'dev' | 'built';
/** 実行先の種類。chrome と safari-ios はウェブ、ほかはアプリそのものを動かします */
export type TargetKind = 'chrome' | 'safari-ios' | 'electron' | 'mac-app' | 'ios-app' | 'android-app';

interface TargetCommon {
  /** パネルでの表示名 */
  title?: string;
  /** この実行先だけの保存先。省くと、設定の storage を使います */
  storage?: Storage;
}
interface WebTarget extends TargetCommon { /** 設定の app の、どちらを開くか */ app: AppMode }
interface AppTarget extends TargetCommon {
  /** アプリをビルドするコマンド。コマンドを起動して最初に実行するときと、パネルで実行先などの条件を変えたときに動きます */
  build?: string;
  /** 画面を開発サーバーから読む場合か、アプリが使う API サーバーも一緒に起動する場合だけ。設定の app の、どちらを起動しておくか */
  app?: AppMode;
  /** アプリへ渡す環境変数。Android では、起動の Intent の文字列の extra として渡します */
  env?: Record<string, string>;
}
/** Chrome。ウェブアプリと、画面だけをブラウザで開けるアプリに使います */
export interface ChromeTarget extends WebTarget { kind: 'chrome'; /** 既定は 'pc' */ size?: 'pc' | 'mobile' }
/** 専用の iOS シミュレーターの Safari */
export interface SafariIosTarget extends WebTarget { kind: 'safari-ios' }
export interface ElectronTarget extends AppTarget {
  kind: 'electron';
  /** ソースから起動する場合の、アプリのフォルダかファイル。既定は '.' */
  entry?: string;
  /** 配布と同じ形のアプリ（.app）。書くと、entry の代わりにこれを起動します */
  path?: string;
  args?: string[];
}
/** macOS のアプリ（Tauri など） */
export interface MacAppTarget extends AppTarget { kind: 'mac-app'; /** .app の場所 */ path: string; args?: string[] }
/** 専用の iOS シミュレーターに入れるアプリ（Capacitor・React Native・ネイティブ） */
export interface IosAppTarget extends AppTarget { kind: 'ios-app'; /** シミュレーター用にビルドした .app の場所 */ path: string; args?: string[] }
/** 専用の Android エミュレーターに入れるアプリ */
export interface AndroidAppTarget extends AppTarget { kind: 'android-app'; /** .apk の場所 */ path: string; /** 起動する画面。省くと、アプリの一覧から開く画面 */ activity?: string }
export type TargetConfig = ChromeTarget | SafariIosTarget | ElectronTarget | MacAppTarget | IosAppTarget | AndroidAppTarget;

/** 画面の中の対象。文字列だけを書くと「その名前の、押せるものか文字」を指します。 */
export type Target = string | TargetSpec;
export interface TargetSpec {
  /** button, link, textbox, checkbox, radio, combobox, tab, menuitem, heading, dialog, listitem, img など */
  role?: string;
  /** 読み上げられる名前（ボタンの文字、aria-label など） */
  name?: string;
  /** 入力欄に付いたラベル、またはプレースホルダー */
  label?: string;
  /** 画面に見えている文字。一部だけの一致でもかまいません */
  text?: string;
  /** data-testid（ネイティブでは testID） */
  testId?: string;
  /** ウェブの画面（Electron の画面を含む）専用の逃げ道。ほかの対象では使えません */
  css?: string;
  /** この中だけを探します */
  within?: TargetSpec;
  /** 複数あるときの順番（0 から）。並び順そのものを確かめるときだけ使います */
  nth?: number;
}

export interface Rect { x: number; y: number; width: number; height: number }

export interface TestContext {
  /** 人に見せる1ステップ。操作・期待する結果・中身の順に書きます。 */
  step(operation: string, expect: string, body: () => Promise<void> | void): Promise<void>;
  /** アプリ内のページを開きます（例：'/settings'）。モバイルのアプリでは、アプリが受け付ける URL（例：'myapp://settings'）を書きます。 */
  open(path: string): Promise<void>;
  /** 枠を出してから押します。 */
  tap(target: Target): Promise<void>;
  /** 入力欄の中身を消してから、1文字ずつ入力します。secret を付けた値とパスワード欄の値は、パネルにも記録にも出しません。 */
  fill(target: Target, text: string, options?: { secret?: boolean }): Promise<void>;
  /** 選択欄から、表示名で選びます。OS の選択メニューは開きません。 */
  select(target: Target, optionLabel: string): Promise<void>;
  /** 対象が見えるところまでスクロールします。 */
  scrollTo(target: Target): Promise<void>;
  back(): Promise<void>;
  reload(): Promise<void>;
  /** アプリを終了して、開き直します。保存したデータは残ります。ウェブでは、項目の始めのページを開き直します。 */
  restart(): Promise<void>;
  /** 枠を出してから、長く押します。既定は1秒です。 */
  longPress(target: Target, seconds?: number): Promise<void>;
  /** from を押したまま、to まで動かします。 */
  drag(from: Target, to: Target): Promise<void>;
  /** キーを押します（例：'Enter'、'Meta+S'）。 */
  key(keys: string): Promise<void>;
  /** PC のアプリのメニューバーから選びます（例：t.menu('ファイル', '保存')）。 */
  menu(...names: string[]): Promise<void>;
  /** 見えるようになるまで待って確かめます。 */
  see(target: Target): Promise<void>;
  /** 見えなくなるまで待って確かめます。 */
  notSee(target: Target): Promise<void>;
  /** 入力欄の値を確かめます。 */
  seeValue(target: Target, value: string): Promise<void>;
  /** 見えている数を確かめます。 */
  seeCount(target: Target, count: number): Promise<void>;
  /** 自由な判定。関数が true を返すまで待ちます。例外は「まだ満たさない」とみなします。 */
  check(description: string, test: () => unknown): Promise<void>;
  /** 動きを人に見せるための間。速度の設定に従います。 */
  watch(ms: number): Promise<void>;
  /** いま選ばれている実行条件 */
  readonly env: { /** 実行先の名前。targets を書いていなければ view と同じ */ target: string; view: ViewKind | Exclude<TargetKind, 'chrome' | 'safari-ios'>; app?: AppMode; services: Record<string, string>; url: string };
}

export interface Item {
  id: string;
  title: string;
  /** 最初に開くページ。既定は '/'。モバイルのアプリでは、アプリが受け付ける URL も書けます */
  start: string;
  /** この項目だけの事前準備。リセットの後、ページを開く前に呼ばれます。 */
  prepare?: (ctx: PrepareContext) => Promise<void> | void;
  /** この項目を実行しない表示方法か、実行先の名前 */
  skipOn: string[];
  run: (t: TestContext) => Promise<void>;
}
export interface Category { id: string; title: string; items: Item[] }
export interface PrepareContext { url: string; dir?: string; env: Record<string, string> }

export interface AppLaunch {
  /** アプリを起動するコマンド */
  command: string;
  /** 起動後に開く URL。ポートは普段の開発用と分けてください */
  url: string;
  cwd?: string;
  env?: Record<string, string>;
  /** 起動を待つ上限（ミリ秒）。既定は 60000 */
  timeout?: number;
}

export interface StorageContext {
  /** 動いているアプリの URL。サーバーのないアプリでは空 */
  url: string;
  /** アプリそのものを動かす実行先だけ。画面越しに目印を確かめるのに使います */
  screen?: { /** その文字が、いま画面に見えているか */ shows(text: string): Promise<boolean>; /** アプリを開き直します */ restart(): Promise<void> };
  /** この保存先が持っているはずの目印 */
  marker: string;
  /** fileStorage の場合の、テスト専用フォルダ */
  dir: string;
  env: Record<string, string>;
}

/** 保存先。fileStorage / customStorage / browserStorage / appStorage で作ります。 */
export interface Storage {
  kind: 'file' | 'custom' | 'browser' | 'app';
  name: string;
  env: Record<string, string>;
  /** @internal */ open(projectDir: string): Promise<OpenedStorage>;
}
export interface OpenedStorage {
  dir: string;
  marker: string;
  env: Record<string, string>;
  /** 保存先を直接読んだ目印 */
  readMarker(ctx: StorageContext): Promise<unknown>;
  /** 動いているアプリ越しに見えた目印 */
  seenByApp(ctx: StorageContext): Promise<unknown>;
  reset(ctx: StorageContext): Promise<void>;
  /** ブラウザの中だけに保存する場合 true。確認の対象が Surface になる */
  browserOnly: boolean;
}

export interface ServiceMode {
  /** パネルでの表示名 */
  title?: string;
  /** アプリへ渡す環境変数 */
  env?: Record<string, string>;
  /** ローカルの代替を起動します。返した env がアプリに渡り、stop が終了時に呼ばれます。 */
  start?: () => Promise<{ env?: Record<string, string>; stop?: () => Promise<void> | void }>;
  /** スタブが置き換えた範囲。start を持つ場合は必須 */
  replaces?: string;
  /** スタブでは確かめられないこと。start を持つ場合は必須 */
  notCovered?: string;
}

export interface Feature {
  feature: string;
  /** 期待する結果の根拠にした仕様の場所 */
  spec?: string;
  items?: string[];
  /** テストしない理由。items がない場合は必須 */
  notTested?: string;
}

export interface Config {
  name: string;
  /** シナリオのフォルダ。中の *.scenario.{mjs,js,mts,ts} を読みます。既定は './anomalyhunt' */
  scenarios?: string;
  /** 開発サーバーなど、URL で開くものの起動方法。サーバーを使わないアプリでは省けます */
  app?: Partial<Record<AppMode, AppLaunch>>;
  /** 実行先。名前を付けて並べ、実行するときに1つ選びます。最初に書いたものが既定です。views とは一緒に書けません */
  targets?: Record<string, TargetConfig>;
  storage: Storage;
  services?: Record<string, Record<string, ServiceMode>>;
  /** 使う表示方法。既定は ['pc', 'mobile', 'ios'] */
  views?: ViewKind[];
  features?: Feature[];
  /** 自動判定の制限時間（ミリ秒）。既定は 8000 */
  timeout?: number;
  issue?: { /** 'owner/name'。省略時は git の origin */ repo?: string; labels?: string[] };
  agent?: { /** 確認後、依頼文を標準入力で受け取るコマンド */ command?: string };
}
