/** シナリオと設定の型。利用者が書くものは、すべてここにあります。 */

export type ViewKind = 'pc' | 'mobile' | 'ios';
export type AppMode = 'dev' | 'built';
/** 実行先の種類。chrome と safari-ios はウェブ、ほかはアプリそのものを動かします */
export type TargetKind = 'chrome' | 'safari-ios' | 'electron' | 'mac-app' | 'windows-app' | 'linux-app' | 'ios-app' | 'android-app';
/** 実行しているコンピューターの OS */
export type OsName = 'macos' | 'windows' | 'linux';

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
export interface ChromeTarget extends WebTarget {
  kind: 'chrome';
  /** 既定は 'pc' */
  size?: 'pc' | 'mobile';
  /** 表示の条件と、ページを開く前の準備。項目の browser と合わせて使い、同じものは項目のほうが優先されます */
  browser?: BrowserOptions;
  /**
   * ブラウザの起動の引数（例：['--host-resolver-rules=MAP partner.example.test 127.0.0.1']）。anomalyhunt が付ける引数の後ろに足します。
   * 動作や安全の仕組みを壊すもの（--user-data-dir・--remote-debugging-port・--no-sandbox・--window-size など）は、始める前に断ります
   */
  chromeArgs?: string[];
}
/** 専用の iOS シミュレーターの Safari */
export interface SafariIosTarget extends WebTarget { kind: 'safari-ios' }
export interface ElectronTarget extends AppTarget {
  kind: 'electron';
  /** ソースから起動する場合の、アプリのフォルダかファイル。既定は '.' */
  entry?: string;
  /** 配布と同じ形のアプリ（macOS は .app、Windows は .exe、Linux は実行ファイルか AppImage）。書くと、entry の代わりにこれを起動します */
  path?: string;
  /** アプリの場所の後ろに付ける、起動の引数 */
  args?: string[];
  /** アプリの場所より前に置く引数（例：['-r', './test/block-network.cjs']）。entry で起動するときだけ使えます。相対パスは、設定ファイルのフォルダが基準です */
  electronArgs?: string[];
  /**
   * 普段のデータとの分け方。既定の 'userData' は、--user-data-dir でテスト専用のフォルダを渡します。
   * 'home' は、ホームフォルダごとテスト専用のものに差し替えます。app.setPath を呼ぶアプリや、書類フォルダにも保存するアプリに使います
   */
  isolation?: 'userData' | 'home';
  /** 新しく開いたウィンドウが、ほかと重なるときに、空いている場所へ動かします。既定は false（アプリが決めた位置のまま） */
  tileWindows?: boolean;
  /** 項目の始めの起動でも、ウィンドウを動かしません。並べるときも、縮めず、区画へ寄せません。既定は false（操作パネルとの境や画面の外にはみ出すときだけ、収まる位置まで動かし、そのほかはアプリが決めた位置のまま） */
  keepWindowPosition?: boolean;
}
/** macOS のアプリ（Tauri など） */
export interface MacAppTarget extends AppTarget {
  kind: 'mac-app';
  /** .app の場所 */
  path: string;
  args?: string[];
  /** 項目の始めの起動でも、ウィンドウを動かしません。並べるときも、縮めず、区画へ寄せません。既定は false（操作パネルとの境や画面の外にはみ出すときだけ、収まる位置まで動かし、そのほかはアプリが決めた位置のまま） */
  keepWindowPosition?: boolean;
}
/** Windows のアプリ（Tauri・WPF・WinForms など） */
export interface WindowsAppTarget extends AppTarget {
  kind: 'windows-app';
  /** .exe の場所 */
  path: string;
  args?: string[];
  /** 普段のデータの場所に付く名前（Tauri の identifier など）。実行ファイルの名前と違うときに書きます。普段のデータが書き換わっていないかを見張るのに使います */
  identifier?: string | string[];
  /** mac-app と同じです */
  keepWindowPosition?: boolean;
}
/** Linux のアプリ（Tauri・GTK・Qt など） */
export interface LinuxAppTarget extends AppTarget {
  kind: 'linux-app';
  /** 実行ファイルか AppImage の場所 */
  path: string;
  args?: string[];
  /** 普段のデータの場所に付く名前（Tauri の identifier など）。実行ファイルの名前と違うときに書きます。普段のデータが書き換わっていないかを見張るのに使います */
  identifier?: string | string[];
  /** mac-app と同じです */
  keepWindowPosition?: boolean;
  /** XWayland を使わず、Wayland に直に出して動かします。押す・入力する・確かめるだけができ、枠・撮影・マウスを使う細かい操作はできません。既定は false（XWayland がなければ、自動でこの動かし方になります） */
  wayland?: boolean;
}
/** 専用の iOS シミュレーターに入れるアプリ（Capacitor・React Native・ネイティブ） */
export interface IosAppTarget extends AppTarget { kind: 'ios-app'; /** シミュレーター用にビルドした .app の場所 */ path: string; args?: string[] }
/** 専用の Android エミュレーターに入れるアプリ */
export interface AndroidAppTarget extends AppTarget { kind: 'android-app'; /** .apk の場所 */ path: string; /** 起動する画面。省くと、アプリの一覧から開く画面 */ activity?: string }
export type TargetConfig = ChromeTarget | SafariIosTarget | ElectronTarget | MacAppTarget | WindowsAppTarget | LinuxAppTarget | IosAppTarget | AndroidAppTarget;

/** ブラウザ（Chrome）の表示の条件と、ページを開く前の準備 */
export interface BrowserOptions {
  /** 表示領域の大きさ */
  viewport?: { width: number; height: number };
  /** 例：'America/New_York' */
  timezone?: string;
  /** 配色（ダークモード）。既定は、OS の設定のまま */
  colorScheme?: 'light' | 'dark';
  /** ページのコードより先に、ページの中で動かす関数。ページを開くたびに動きます。外側の変数は使えないので、値は arg で渡します（JSON にできるもの） */
  init?: (() => void) | { run: (arg: any) => void; arg: unknown };
  /** 通信の差し替え。先に書いたものが優先されます */
  routes?: Route[];
  /** 見た目の判定が通っていても、失敗にするもの。既定では、どれも失敗にしません。項目に書くと、書いたものだけが、実行先のものと入れ替わります */
  failOn?: FailOn;
}
export interface FailOn {
  /** ページのスクリプトの、受け止められていない例外と Promise の失敗 */
  pageError?: boolean;
  /** サーバーの 5xx の応答。true ならすべての宛先、並べればその宛先だけ（例：'http://localhost:3000/**'。* の意味は routes の url と同じです）。routes と t.route で返したものは数えません */
  serverError?: boolean | (string | RegExp)[];
}
/** 差し替えの答え。'abort' は通信の失敗、'pass' は本物へ通します */
export type RouteAnswer = 'abort' | 'pass' | { status?: number; headers?: Record<string, string>; /** JSON にして返す値 */ json?: unknown; /** そのまま返す中身。画像などは Buffer で渡します */ body?: string | Uint8Array; contentType?: string };
export interface RouteRequest { url: string; method: string; headers: Record<string, string>; body: string | null }
export interface Route { /** 宛先。'https://api.example.com/**' のような形（* は / 以外、** はすべて）か、正規表現 */ url: string | RegExp; answer: RouteAnswer | ((request: RouteRequest) => RouteAnswer | Promise<RouteAnswer>) }

/** アプリそのものを動かす実行先の、起動の条件。実行先の設定に重ねます */
export interface LaunchOptions {
  /** 実行先の env に重ねます。undefined を書いたものは渡しません */
  env?: Record<string, string | undefined>;
  /** 書くと、実行先の args の代わりに使います */
  args?: string[];
  /** 書くと、実行先の electronArgs の代わりに使います */
  electronArgs?: string[];
}
/** 1つの項目の中で一緒に動かす、2つ目からのアプリ */
export interface InstanceOptions { start?: string; launch?: LaunchOptions; browser?: BrowserOptions }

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
  /** name・label・text を、一部ではなく全体の一致で探します */
  exact?: boolean;
  /** iframe の中を探します。iframe の title・aria-label・name か、URL の一部を書きます。入れ子なら外側から順に並べます。ウェブと Electron だけで使えます */
  frame?: string | string[];
  /** この中だけを探します */
  within?: TargetSpec;
  /** 複数あるときの順番（0 から）。並び順そのものを確かめるときだけ使います */
  nth?: number;
}

export interface Rect { x: number; y: number; width: number; height: number }

/** 入力の指定 */
export interface TypeOptions {
  /** true なら、値を表示も記録もしません。false は、伏せる値ではないと分かっているとき。普通の入力欄だと確かめられない場所でも、値を出します（パスワード欄だと分かれば、false でも伏せます） */
  secret?: boolean;
  /** 1文字ごとの間隔（ミリ秒）。書くと、速度の設定に関わらず、この間隔で打ちます。人の打つ速さで確かめたいときに使います */
  interval?: number;
}
/** 判定の指定 */
export interface SeeOptions { /** この判定だけの制限時間（ミリ秒）。省くと、設定の timeout */ timeout?: number }
export interface WindowBounds { x: number; y: number; width: number; height: number }
export type SwipeDirection = 'up' | 'down' | 'left' | 'right';

/** ダウンロードで届いたファイル */
export interface DownloadedFile { /** 提案されたファイル名 */ name: string; bytes: Buffer; /** 文字として読みます。既定は UTF-8 */ text(encoding?: string): string }

/** 1つのアプリの画面に対する、操作と判定 */
export interface AppContext {
  /** アプリ内のページを開きます（例：'/settings'）。モバイルのアプリでは、アプリが受け付ける URL（例：'myapp://settings'）を書きます。 */
  open(path: string): Promise<void>;
  /** 枠を出してから押します。 */
  tap(target: Target): Promise<void>;
  /** 続けて2回押します。 */
  doubleTap(target: Target): Promise<void>;
  /** マウスを重ねます。モバイルの実行先では使えません。 */
  hover(target: Target): Promise<void>;
  /** 右クリックします。開いたメニューの項目は、続けて t.tap で押します。モバイルの実行先では使えません。 */
  rightClick(target: Target): Promise<void>;
  /** 入力欄の中身を消してから、1文字ずつ入力します。secret を付けた値とパスワード欄の値は、パネルにも記録にも出しません。日付・時刻・色・つまみの欄（input の type）では、'2026-12-28' のような値を、押さずにまとめて入れます。 */
  fill(target: Target, text: string, options?: TypeOptions): Promise<void>;
  /** 中身を消さずに、いまカーソルのある場所へ1文字ずつ打ちます。 */
  type(text: string, options?: TypeOptions): Promise<void>;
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
  /** 対象の中に、押したまま線を描きます。点は、対象の左上を [0, 0]、右下を [1, 1] とする割合で、2つ以上並べます。 */
  draw(target: Target, points: [number, number][]): Promise<void>;
  /** 対象の上から、指で払います。distance は動かす長さ（既定は、対象の大きさの7割か 200 の、大きいほう）。 */
  swipe(target: Target, direction: SwipeDirection, distance?: number): Promise<void>;
  /** ファイルの選択を開くもの（input type="file" か、それを開くボタン）を押し、ファイルを渡します。相対パスは、設定ファイルのフォルダが基準です。 */
  attach(target: Target, files: string | string[]): Promise<void>;
  /** 対象の上に、ファイルを落とします。 */
  dropFiles(target: Target, files: string | string[]): Promise<void>;
  /** いまカーソルのある場所に貼り付けます。パソコンのクリップボードは使いません。 */
  paste(content: string | { files: string | string[] }): Promise<void>;
  /** キーを押します（例：'Enter'、'ControlOrMeta+S'）。ControlOrMeta は、macOS では command、ほかの OS では Ctrl です。 */
  key(keys: string): Promise<void>;
  /** PC のアプリのメニューバーから選びます（例：t.menu('ファイル', '保存')）。 */
  menu(...names: string[]): Promise<void>;

  /** これから操作するウィンドウを、タイトルか URL の一部で選びます。何も渡さなければ、自動（手前に来たもの）に戻します。Electron だけで使えます。 */
  window(which?: { title?: string; url?: string; /** 複数あるときの、開いた順番（0 から） */ nth?: number }, /** パネルに出す呼び名 */ name?: string): Promise<void>;
  /** ウィンドウの位置と大きさを変えます。位置は、画面の左上が原点です。Chrome の幅と高さは、表示領域の大きさです。 */
  setWindow(bounds: Partial<WindowBounds>): Promise<void>;
  /** ウィンドウの位置と大きさを確かめます。書いたものだけを比べます。 */
  seeWindow(bounds: Partial<WindowBounds>, options?: SeeOptions): Promise<void>;

  /** 次に開く alert・confirm・prompt への答えを、先に決めておきます。true は OK、false はキャンセル、文字は prompt への答えです。 */
  answerDialog(answer: boolean | string): Promise<void>;
  /** 決めておいた答えで閉じたダイアログの文言を、開いた順に確かめます。 */
  seeDialog(message: string, options?: SeeOptions): Promise<void>;
  /** 通信を差し替えます。後から書いたものが優先されます。Chrome と Electron だけで使えます。 */
  route(url: Route['url'], answer: Route['answer']): Promise<void>;

  /** open の中の操作で開いた新しいタブを受け取ります。返したものには、t と同じ操作と判定があります。使い終えたら close で閉じます。Chrome だけで使えます。 */
  newTab(open: () => unknown, options?: NewTabOptions): Promise<TabContext>;
  /** start の中の操作で始まったダウンロードを受け取ります。ファイルは、普段のダウンロードのフォルダには残りません。Chrome だけで使えます。 */
  download(start: () => unknown, options?: SeeOptions): Promise<DownloadedFile>;

  /** 配色（ダークモード）を、途中で切り替えます。Chrome だけで使えます。 */
  setColorScheme(scheme: 'light' | 'dark'): Promise<void>;

  /** 最後の手段。ページの中で関数を動かし、返した値を受け取ります。関数の中では、外側の変数を使えません。値は arg で渡します。 */
  evaluate<R, A = undefined>(description: string, fn: (arg: A) => R | Promise<R>, arg?: A, options?: SeeOptions): Promise<R>;
  /** 最後の手段。Electron のメインプロセスで関数を動かします。1つ目の引数は、require('electron') の中身です。 */
  evaluateMain<R, A = undefined>(description: string, fn: (electron: any, arg: A) => R | Promise<R>, arg?: A, options?: SeeOptions): Promise<R>;

  /** 見えるようになるまで待って確かめます。 */
  see(target: Target, options?: SeeOptions): Promise<void>;
  /** 見えなくなるまで待って確かめます。 */
  notSee(target: Target, options?: SeeOptions): Promise<void>;
  /** スクロールしなくても、画面の中に全体が入っていることを確かめます。 */
  seeInView(target: Target, options?: SeeOptions): Promise<void>;
  /** 押せる状態（有効）であることを確かめます。 */
  seeEnabled(target: Target, options?: SeeOptions): Promise<void>;
  /** 無効になっていることを確かめます。 */
  seeDisabled(target: Target, options?: SeeOptions): Promise<void>;
  /** 入力欄の値を確かめます。 */
  seeValue(target: Target, value: string, options?: SeeOptions): Promise<void>;
  /** いまのページの URL を確かめます。'/settings' はパスの一致、'https://…' は URL の一致（? と # は、書いたときだけ比べます）、正規表現は URL の一部の一致です。ウェブと Electron で使えます。 */
  seeUrl(url: string | RegExp, options?: SeeOptions): Promise<void>;
  /** 見えている数を確かめます。 */
  seeCount(target: Target, count: number, options?: SeeOptions): Promise<void>;
  /** 自由な判定。関数が true を返すまで待ちます。例外は「まだ満たさない」とみなします。 */
  check(description: string, test: () => unknown, options?: SeeOptions): Promise<void>;
}

export interface NewTabOptions extends SeeOptions { /** パネルに出す呼び名。既定は「新しいタブ」 */ name?: string }
/** t.newTab で受け取った、新しいタブ */
export interface TabContext extends AppContext {
  /** このタブを閉じ、開いた元のタブを手前に出します。もう閉じていれば、元のタブを出すだけです。 */
  close(): Promise<void>;
}

/** 専用のシミュレーターとエミュレーターで、テスト対象のアプリの外を扱います */
export interface DeviceContext {
  /** ホーム画面へ戻ります。 */
  home(): Promise<void>;
  /** アプリを手前に出します。id は、iOS のバンドル ID か、Android のパッケージ名。省くと、テスト対象のアプリに戻ります（開き直しはしません）。 */
  open(id?: string): Promise<void>;
  /** ほかのアプリの画面への、操作と判定。'home' は、ホーム画面（ウィジェットを含む）です。先に home か open で、その画面を出しておきます。 */
  app(id: string, /** パネルに出す呼び名 */ name?: string): AppContext;
  /** 端末へファイルを入れます。画像と動画は写真のアプリから、ほかはファイルのアプリから選べます。相対パスは、設定ファイルのフォルダが基準です。 */
  addFile(file: string): Promise<void>;
  /** テスト対象のアプリが保存したファイルを読みます。パスは、アプリの保存場所の中の相対パスです。 */
  readFile(path: string, options?: { /** iOS の App Group の中を読むとき */ group?: string }): Promise<Buffer>;
}

export interface TestContext extends AppContext {
  /** 人に見せる1ステップ。操作・期待する結果・中身の順に書きます。 */
  step(operation: string, expect: string, body: () => Promise<void> | void): Promise<void>;
  /** 人に操作してもらうステップ。パネルに操作を示し、中身の判定が満たされるまで、長めに待ちます。 */
  byHand(operation: string, expect: string, body: () => Promise<void> | void, options?: { /** 待つ上限（ミリ秒）。既定は5分 */ timeout?: number }): Promise<void>;
  /** 動きを人に見せるための間。速度の設定に従います。 */
  watch(ms: number): Promise<void>;
  /** この環境では確かめられないと分かったときに、理由を添えて、ここで項目をやめます。結果は、失敗ではなく「対象外」になります。await を付けてください。 */
  skip(reason: string): Promise<never>;
  /** 項目の instances に書いた、一緒に動いているアプリ */
  app(name: string): AppContext;
  /** アプリの外の操作。ios-app と android-app だけで使えます。 */
  readonly device: DeviceContext;
  /** いま選ばれている実行条件 */
  readonly env: { /** 実行先の名前。targets を書いていなければ view と同じ */ target: string; view: ViewKind | Exclude<TargetKind, 'chrome' | 'safari-ios'>; /** 実行しているコンピューターの OS */ os: OsName; app?: AppMode; services: Record<string, string>; url: string };
}

export interface Item {
  id: string;
  title: string;
  /** 最初に開くページ。既定は '/'。モバイルのアプリでは、アプリが受け付ける URL も書けます */
  start: string;
  /** この項目だけの事前準備。リセットの後、ページを開く前に呼ばれます。 */
  prepare?: (ctx: PrepareContext) => Promise<void> | void;
  /** この項目を実行しない表示方法か、実行先の名前か、OS（'macos'・'windows'・'linux'） */
  skipOn: string[];
  /** この項目だけの、起動の条件。アプリそのものを動かす実行先で使います。ウェブの実行先では動かせないので、skipOn に書いてください */
  launch?: LaunchOptions;
  /** この項目だけの、ブラウザの条件。Chrome だけで使えます。ほかの実行先は、skipOn に書いてください */
  browser?: BrowserOptions;
  /** 一緒に動かす、2つ目からのアプリ。名前を付け、t.app(名前) で操作します。保存先は、それぞれに分かれます */
  instances?: Record<string, InstanceOptions>;
  /** 項番を指定したときだけ動かします。全件の実行には含めません。カテゴリの実行では、カテゴリの項目がすべて manual のときだけ動かします */
  manual?: boolean;
  /** 画面を出しているときだけ動かします。--headless では、アプリを起動せずに「対象外」にします。人の操作や、本物の OS の機能を使う項目に書きます */
  attended?: boolean;
  run: (t: TestContext) => Promise<void>;
}
export interface Category { id: string; title: string; items: Item[] }
export interface PrepareContext {
  url: string; dir?: string; env: Record<string, string>;
  /** アプリの保存場所にしている、テスト専用のフォルダ。Electron では userData、isolation: 'home' と PC のアプリではホームフォルダ */
  appDir?: string;
  /** 項目の instances ごとの保存先 */
  instances: Record<string, { dir?: string; appDir?: string }>;
  /** この環境では確かめられないと分かったときに、理由を添えて、項目を始めずにやめます。結果は「対象外」になります */
  skip(reason: string): never;
}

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
  /** アプリの保存場所にしている、テスト専用のフォルダ。Electron では userData、isolation: 'home' と PC のアプリではホームフォルダ */
  appDir?: string;
  env: Record<string, string>;
  /** 項目の instances で一緒に動かす、2つ目からのアプリなら、その名前 */
  instance?: string;
}

/** 保存先。fileStorage / customStorage / browserStorage / appStorage で作ります。 */
export interface Storage {
  kind: 'file' | 'custom' | 'browser' | 'app';
  name: string;
  env: Record<string, string>;
  /** @internal */ open(projectDir: string, /** 一緒に動かす、2つ目からのアプリの名前 */ instance?: string): Promise<OpenedStorage>;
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
  /** 初期データを置きます。アプリ自身の保存場所も空にした後に呼ばれます */
  seed?(ctx: StorageContext): Promise<void>;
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
  /** 使う表示方法。既定は ['pc', 'mobile', 'ios']。iOS は macOS だけで動くので、ほかの OS では ['pc', 'mobile'] */
  views?: ViewKind[];
  features?: Feature[];
  /** 自動判定の制限時間（ミリ秒）。既定は 8000 */
  timeout?: number;
  /** 操作パネルと、entry で起動する Electron の本体の場所（macOS では .app も書けます）。省くと、このプロジェクトの electron を使います */
  electron?: string;
  issue?: { /** 'owner/name'。省略時は git の origin */ repo?: string; labels?: string[] };
  agent?: { /** 確認後、依頼文を標準入力で受け取るコマンド */ command?: string };
}
