# 実行先の選び方（ウェブ・PC アプリ・モバイルアプリ）

どのアプリを、どの形で動かすかを決めます。シナリオの書き方は、どれでも同じです。

- **ウェブアプリだけ**なら、設定の `views` と `app` を使います（[README.md](README.md#設定)）。このページの設定は要りません。
- **アプリそのもの**を動かすなら、設定に `targets` を書きます。`views` とは一緒に書けません。

## 1. フレームワークから候補を決める

`package.json`・設定ファイル・フォルダの構成を見て、使っているものを確かめます。

| 見つかるもの | フレームワーク | 普段（速い） | 公開前（実物に近い） |
|---|---|---|---|
| `electron` の依存 | Electron | `electron` と `entry`（ソースから起動） | `electron` と `path`（配布と同じ形。macOS は `.app`、ほかは実行ファイル） |
| `src-tauri/` | Tauri | `mac-app`・`windows-app`・`linux-app`（デバッグビルド） | 同じ（リリースビルド） |
| `capacitor.config.*` | Capacitor | `chrome` の `size: 'mobile'` | `ios-app`・`android-app` |
| `react-native`・`expo` の依存 | React Native | `ios-app`・`android-app`（デバッグビルド） | 同じ（リリースビルド） |
| `*.xcodeproj`・`build.gradle` だけ | ネイティブ | `ios-app`・`android-app`・`mac-app` | 同じ（リリースビルド） |
| `*.csproj`・`CMakeLists.txt`・`meson.build` など、Windows か Linux の画面のあるアプリ | WPF・WinForms・GTK・Qt など | `windows-app`・`linux-app` | 同じ（リリースビルド） |

- 眺める人が普段選ぶものを、**最初に**書きます。最初のものが既定になります。
- `electron` でテストするアプリの Electron は、30.5.1 以降が必要です（使っている Playwright が、Node.js 20.16 以降を含む版を必要とするため）。
- 複数の OS へ配る PC アプリは、`mac-app`・`windows-app`・`linux-app` を並べて書きます。動かしている OS のものだけが選べます。`electron` は、1つ書けばどの OS でも動きます。
- Capacitor の `chrome` は、画面だけを速く確かめるためのものです。カメラや通知などのネイティブの機能は動きません。
  **`ios-app` か `android-app` を必ず一緒に書きます。**
- Electron を `chrome` で動かさないでください。`preload` で渡す API がブラウザにはなく、多くの画面が動きません。

どれを使うかで迷ったら、候補と違いを利用者に示して選んでもらいます。

## 2. 設定に書く

```js
import { appStorage, defineConfig } from '@tomk79/anomalyhunt';

export default defineConfig({
  name: 'メモ帳',
  scenarios: './anomalyhunt',
  targets: {
    ios:     { kind: 'ios-app',     title: 'iPhone',  path: 'ios/build/Build/Products/Debug-iphonesimulator/App.app', build: 'npm run build:ios' },
    android: { kind: 'android-app', title: 'Android', path: 'android/app/build/outputs/apk/debug/app-debug.apk',       build: 'npm run build:android' },
  },
  storage: appStorage({ reason: '端末の中だけに保存し、サーバーとは通信しない' }),
  features: [ /* coverage.md */ ],
});
```

| 項目 | 使える種類 | 意味 |
|---|---|---|
| `kind` | すべて | `chrome`・`safari-ios`・`electron`・`mac-app`・`windows-app`・`linux-app`・`ios-app`・`android-app` |
| `title` | すべて | パネルに出る名前 |
| `path` | `electron` 以外のアプリでは必須 | `.app`・`.exe`・`.apk`、Linux の実行ファイルか AppImage の場所。`electron` では、配布と同じ形を動かすときだけ書く |
| `identifier` | `windows-app`・`linux-app` | アプリの識別子（Tauri の `identifier` など）。普段のデータのフォルダの名前が、実行ファイルの名前と違うときは、**必ず書く**（書かないと、書き換わっても気づけないことがある）。配列で複数書ける |
| `wayland` | `linux-app` | `true` にすると、XWayland を使わず、Wayland に直に出す（[下](#linux-の画面)） |
| `entry` | `electron` | ソースから起動するときの、アプリのフォルダ。既定は `.` |
| `build` | アプリ | ビルドのコマンド。動く時期は[下](#ビルドのしかた) |
| `app` | すべて | 設定の `app` の `dev` か `built`。`chrome`・`safari-ios` では必須。アプリでは、画面を開発サーバーから読む場合か、アプリが使う API サーバーも一緒に起動する場合だけ（[5.](#アプリが使うサーバーも一緒に起動する)） |
| `env` | アプリ | アプリへ渡す環境変数。Android では、起動の Intent の文字列の extra になる |
| `args` | `electron`・`mac-app`・`windows-app`・`linux-app`・`ios-app` | 起動の引数。アプリの場所の後ろに付く |
| `electronArgs` | `electron`（`entry` だけ） | アプリの場所より前に置く引数。先に読み込むファイル（`['-r', './test/block-network.cjs']`）など |
| `isolation` | `electron` | 普段のデータとの分け方。`'userData'`（既定）か `'home'`（[下](#electron-をホームごと分ける)） |
| `tileWindows` | `electron` | `true` にすると、新しく開いたウィンドウを、ほかと重ならない場所へ動かす |
| `keepWindowPosition` | `electron`・`mac-app`・`windows-app`・`linux-app` | `true` にすると、項目の始めの起動でも、ウィンドウを動かさない。並べるときも縮めない（[下](#ウィンドウの置き場所)） |
| `browser` | `chrome` | 大きさ・タイムゾーン・配色・通信の差し替えなど（[scenarios.md](scenarios.md#項目ごとの条件)） |
| `chromeArgs` | `chrome` | ブラウザの起動の引数（[下](#chrome-の起動の引数)） |
| `activity` | `android-app` | 起動する画面。普通は省く |
| `size` | `chrome` | `pc`（既定）か `mobile` |
| `storage` | すべて | この実行先だけの保存先。省くと、設定の `storage` |

どのアプリにも、環境変数（Android では extra）`ANOMALYHUNT=1` が渡ります。
`env`・`args`・`electronArgs`・`browser` は、項目ごとに変えられます（[scenarios.md](scenarios.md#項目ごとの条件)）。

### Chrome の起動の引数

```js
targets: { web: { kind: 'chrome', app: 'dev', chromeArgs: ['--host-resolver-rules=MAP partner.example.test 127.0.0.1'] } },
```

anomalyhunt が付ける引数の後ろに足します。`instances` で開く2つ目からの Chrome にも、`--headless` でも効きます。`'--名前'` か `'--名前=値'` の形で書きます。

- **次のものは、始める前に断ります。** サンドボックスを外すもの（`--no-sandbox` など）、プロファイル（`--user-data-dir` など）、操作のための接続（`--remote-debugging-port` など）、ウィンドウの位置と大きさ、画面のつなぎ方（`--ozone-platform`・`--class` など）、`--headless`。
- `--disable-features`・`--enable-features`・`--blink-settings` は、もとから付いている値とつなげて、1つにします。
- ほかの引数を2つ書くと、断ります。Chrome は後ろの1つしか使わないためです。`--host-resolver-rules` の規則は、1つの引数の中にコンマで並べます。いまの anomalyhunt は、この引数を自分では使いません。使うようになったら、同じようにつなげます。
- 引数の意味は Chrome が決めていて、版によって変わることがあります。名前の書き間違いは、Chrome も知らせません。

### ウィンドウの置き場所

操作パネルは画面の右端に出ます。その左側を、アプリを置く範囲にします。

- **Electron と、OS のアプリ**（`mac-app`・`windows-app`・`linux-app`）：項目の始めの起動では、アプリが決めた位置（中央に置く、前の位置に戻すなど）のままにします。操作パネルの下や画面の外にはみ出すときだけ、はみ出した向きに、収まる位置まで寄せます。Electron では、何も操作しないうちに、起動の画面（スプラッシュ）が消えて別のウィンドウに替わったときも、そのウィンドウを同じように寄せます（OS のアプリでは、最初のウィンドウだけです）。`t.restart()` で開き直したときは動かしません。`keepWindowPosition: true` にすると、項目の始めでも動かしません。並べるとき（[1つの項目で、アプリを複数動かす](scenarios.md#1つの項目でアプリを複数動かす)）も、縮めず、区画へ寄せません。
- **iOS シミュレーターと Android エミュレーター**：ウィンドウがはみ出していれば、収まる位置まで動かします。操作パネルのない画面（副画面）に全部見えているときは、動かしません。項目の始めごとに確かめ直すので、途中で手で動かしても戻します。収まらないほど大きいとき（全画面表示を含む）は、小さくするように知らせて中止します。macOS では、この操作に「アクセシビリティ」の権限が要ります。権限がなくて動かせなければ、中止して知らせるので、ウィンドウを手で動かしてから始め直してください。

### ビルドのしかた

`build` は、`npx anomalyhunt` を起動して最初に実行するときと、パネルで実行先などの条件を変えたときに動きます。
`--no-build` を付けると動かしません。
**パネルを開いたままアプリのコードを直しても、同じ条件で始め直すだけでは、直す前のビルドのままです。** 直したら、コマンドを終了して起動し直します。
`app` の `built` も同じです。

`path` には、次の形のものを指定します。

- **iOS**：シミュレーター用のビルドです。実機用の `.app` は入りません。
  `xcodebuild -scheme App -sdk iphonesimulator -derivedDataPath build -destination 'generic/platform=iOS Simulator' build`
- **Android**：署名の付いた `.apk` です。`./gradlew assembleDebug` で作れます。`.aab` は使えません。
- **Tauri**：macOS は、`npx tauri build --debug --bundles app` で作った `.app` です。Windows と Linux は、`npx tauri build --debug --no-bundle` で作った、`src-tauri/target/debug/` の実行ファイルです。**普段使うアプリとは別の `identifier` を付けたテスト用の設定**で作ることを勧めます。
- **Windows のアプリ**：`.exe` です。MSIX（Microsoft Store の形）は保存先を分けられないので、包む前の `.exe` を指定します。インストーラーは指定できません。
- **Linux のアプリ**：実行ファイルか AppImage です。Flatpak と Snap は、包む前の実行ファイルを指定します。
- **Electron（配布と同じ形）**：`nodeCliInspect` の fuse を無効にしたアプリは、外から操作できません。
  配布用の設定は変えず、この fuse だけを有効にしたテスト用のビルドを別に作ります。

## 3. 準備

```sh
npx anomalyhunt doctor            # 設定に書いた実行先だけを確かめ、足りないものを知らせる
npx anomalyhunt simulator create  # iOS：専用のシミュレーター「Anomaly Hunt」を作る（省くと、始めるときに作るかを聞く）
npx anomalyhunt emulator create   # Android：専用のエミュレーター「Anomaly_Hunt」を作る（同上）
```

macOS では、次のものと権限が要ります。

| 種類 | 要るもの | macOS の権限（使っているターミナルかエディタに付ける） |
|---|---|---|
| `chrome` | Google Chrome | なし |
| `electron` | Xcode のコマンドラインツール | アクセシビリティ。OS のダイアログが開いている間の画像も残すなら、画面収録とシステムオーディオ録音 |
| `mac-app` | Xcode のコマンドラインツール | アクセシビリティと、画面収録とシステムオーディオ録音 |
| `ios-app`・`safari-ios` | Xcode（27.3 で確認。ほかの版は未確認）と、iOS のシミュレーター | 画面収録とシステムオーディオ録音。ウィンドウがはみ出したときに動かすなら、アクセシビリティ |
| `android-app` | Android SDK（Platform 33 以上・Build-Tools・Emulator・システムイメージ）と JDK 11 以上 | 画面収録とシステムオーディオ録音。ウィンドウがはみ出したときに動かすなら、アクセシビリティと、Xcode のコマンドラインツール |

Windows と Linux では、付ける権限はありません。次のものが要ります。

| 種類 | Windows | Linux |
|---|---|---|
| `chrome` | Google Chrome（なければ Microsoft Edge） | Google Chrome。なければ Microsoft Edge か、`npx playwright-core install --with-deps chromium` で入れたもの |
| `electron`・`windows-app`・`linux-app` | .NET Framework 4（始めから入っている） | Python 3 と、AT-SPI の部品（Ubuntu では `python3-gi`・`gir1.2-atspi-2.0`・`at-spi2-core`） |
| `android-app` | Android SDK（中身は macOS と同じ）と JDK 11 以上 | 同左。仮想化（KVM）を使えること |

- Windows で管理者として動くアプリは、管理者として開いた端末からでないと操作できません。
- Linux では、OS の設定によって、npm で入れた Electron がサンドボックスを使えません（Ubuntu 23.10 以降など）。`doctor` が知らせる手順で、権限を付けます。
- Linux の操作パネルには、画面（環境変数 `DISPLAY` か `WAYLAND_DISPLAY`）と、Electron に要る OS の部品が要ります。足りなければ、始める前に、足りないものを知らせて終わります（終了コードは 1）。CI など、画面のないところでは `--headless` を使います。導入（`npm ci`）には、画面も Chrome も要りません。

- 専用のシミュレーターやエミュレーターがないまま始めると、操作パネルで、作るかを聞きます（`--headless` を端末から動かしたときは、端末で聞きます）。答える人がいないとき（端末につながっておらず、`--headless`・`--exit`・`--keep-going` のどれかを付けた実行）は、聞かずに中止するので、先に `create` を実行してください。
- `emulator create` の後ろには、使うシステムイメージを書けます。省くと、入っている中で最も新しい版の、Google Play のないものを優先して選びます。
- macOS の権限は、人がシステム設定で付けます。エージェントが代わりに変えないでください。
- **許可は、そのアプリを終了して開き直すまで効きません。** VS Code などのエディタの中の端末から動かしているときは、端末を開き直すだけでは足りないので、エディタごと終了します。一覧にアプリがなければ「+」で足します。
- macOS の `doctor` は、シミュレーターとエミュレーターの実行先で「アクセシビリティ」の権限がないと、注意を出します（失敗にはしません）。権限がないと、ウィンドウが画面からはみ出していたときに、起動を待った後で中止になります。
- 初回は、操作役の小さなプログラムを手元でビルドするので（Linux を除く）、数十秒ほど余分にかかります。できたものは `.anomalyhunt/tools/` に置かれます。
- **専用のシミュレーターとエミュレーターだけを使います。** 普段お使いのものと、実機には触れません。
- 実行中は、画面のロックを解除しておきます。ロック中は、OS がアプリの画面を読ませないことがあります。
- `electron` のダイアログ・メニュー・ショートカットと、`mac-app`・`windows-app`・`linux-app` のすべての操作は、本物のマウスとキーボードの入力として送ります。
  **実行中は、ほかのアプリを操作しないでください。** 押す場所がほかのアプリに隠れているときは、押さずに失敗にします。
- Electron のアプリが、操作の途中で 30 秒答えなければ（重い処理や、`showMessageBoxSync` のダイアログが開いたままのときなど）、アプリを止めて、その項目を失敗にします。次の項目は、開き直したアプリで進みます。
- 実行中は、操作パネルが `⌥Space`（Windows と Linux では `Ctrl+Alt+Space`）を一時停止のキーとして使います。アプリが同じキーをグローバルショートカットにしていると、競合します。

### Linux の画面

X11 と Wayland のどちらでも動きます。Wayland の決まりでは、ほかのアプリのウィンドウの位置を調べることも、マウスを動かすこともできません。そこで、**動かすアプリと Chrome を XWayland につなぎます。** GNOME・KDE・sway などには普通は入っていて、設定は要りません。
ウィンドウを並べて表示する画面（sway・i3）では、テスト中のウィンドウだけを浮かせて動かします。

XWayland がないとき（環境変数 `DISPLAY` がないとき）と、`wayland: true` を書いた `linux-app` では、次のようになります。

| 実行先 | 動くもの | 変わること |
|---|---|---|
| `chrome` | すべての操作と判定 | 枠を、ページの中に描く。ウィンドウの位置は変えられない |
| `electron` | 画面の中の操作、メニュー、`showMessageBox` のダイアログ、ショートカット、ファイルの保存と選択 | 枠は同じく、ページの中に描く。`showMessageBoxSync` と、右クリックで出る OS のメニューは押せない。ウィンドウの位置は変えられない |
| `linux-app`（sway） | すべての操作と判定、画像の記録 | 枠は出ない |
| `linux-app`（GNOME・KDE など、ほかの画面） | 画面を読むこと、ボタンやリンクを押すこと、スクロール、GTK などの欄への入力 | 読み上げの情報だけで動かす。枠は出ない。`t.key`・ドラッグ・右クリック・`t.hover`・`t.setWindow`・画像の記録と、WebKitGTK（Tauri など）の欄への入力はできない |

このとき、ウィンドウを並べて表示する画面（sway など）では、実行中にほかのウィンドウを開け閉めしないでください。並べ直されて大きさが変わり、押す位置がずれて失敗することがあります。

sway の一覧には、通知や起動メニューなどの面が出てきません。`linux-app` では、押す前に、仮想マウスだけに効くボタンの割り当て（`BTN_TRIGGER_HAPPY40`）を一時的に足し、手前にあるのがアプリのウィンドウかを sway に確かめます。ほかの面が重なっていれば、押しません。
画像を残すときは、ウィンドウを横と縦に1画素ほど動かして写し直し、一緒に動かなかった所（通知やバーなど）を、その高さの端から端まで黒く塗ります。アニメーションなど、撮影の間に変わった所の高さも、黒くなることがあります。画面いっぱいのウィンドウは動かせないので、画像を残せません。
ファイルを選ぶダイアログ（ポータル）は、テスト中のアプリが頼んだものだけを操作します。ほかのアプリのダイアログが同時に開いている間は、見分けられないので、どちらも操作しません。

### Android の配布用のアプリが保存したファイルを読む

`t.device.readFile` は、デバッグ用のアプリなら、どの専用エミュレーターでも使えます。
**配布用のアプリも読むには、Google Play のないシステムイメージ**（`google_apis`）で、専用エミュレーターを作り直します。
Google Play のあるもの（`google_apis_playstore`）は、管理者の権限を使わせないためです。

1. Android Studio の SDK Manager で、「Google APIs」のシステムイメージを追加する（Apple シリコンの Mac では ARM 64 v8a）
2. いまの専用エミュレーターを消す：`$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager delete avd -n Anomaly_Hunt`
3. 作り直す：`npx anomalyhunt emulator create 'system-images;android-36;google_apis;arm64-v8a'`

- 引き換えに、Google Play ストアのアプリは使えなくなります。Google の API（地図、サインインなど）は残ります。
- ストアも要るときは、配布用と同じ設定で `debuggable` だけを有効にした、テスト用のビルドを別に作ります。

## 4. 動かす

```sh
npx anomalyhunt                       # パネルの「実行先」で選ぶ
npx anomalyhunt all --target android
```

動かせない実行先がある項目には、`skipOn: ['android']` のように**実行先の名前**を書きます。
条件を分けるときは、`t.env.target`（名前）か `t.env.view`（種類）を見ます。

## 5. 複数の製品を含むプロジェクト

1つのリポジトリに、ウェブサービス・デスクトップアプリ・モバイルアプリなどが入っているときは、**製品ごとに設定ファイルを分けます。**
`app` に書けるのは1つのアプリの起動方法（`dev` と `built`）だけで、`scenarios` と `features` は、その設定のすべての `targets` で共通だからです。

| 場合 | 設定 |
|---|---|
| 別々のウェブサービス | 分ける |
| 画面や機能が違うウェブとアプリ | 分ける |
| 画面と機能がほぼ同じ iOS と Android | 1つにまとめ、`targets` に並べる |
| ウェブと同じ画面を表示するアプリ | 1つにまとめてもよい。ウェブも `views` ではなく、`targets` の `chrome` で書く |

迷ったら、同じシナリオがほとんど `skipOn` なしで動くかどうかで決めます。

```
repo/
├── package.json     … @tomk79/anomalyhunt は、ここに1回だけ入れる
└── apps/
    ├── web-a/       … それぞれに anomalyhunt.config.mjs と anomalyhunt/ を置く
    ├── web-b/
    ├── desktop/
    └── mobile/      … targets に ios と android
```

```json
"scripts": {
  "anomalyhunt:web-a": "anomalyhunt --config apps/web-a/anomalyhunt.config.mjs",
  "anomalyhunt:mobile": "anomalyhunt --config apps/mobile/anomalyhunt.config.mjs"
}
```

`npm run anomalyhunt:mobile -- all --target android` のように動かします。複数の設定をまとめて動かす機能はありません。
`check` と `doctor` も、設定ごとに `--config` を付けて動かします。
[次のエージェントへの案内](README.md#次のエージェントへの案内を残す)には、すべての設定の場所と、どの製品のものかを書きます。

**設定を分けたら、次のものも設定ごとに分けます。**

- **データベースなどの保存先**：同時に動かないように守られるのは、設定ファイルのあるフォルダごとです。
  別のフォルダの設定が同じ保存先を使うと、一方のリセットが、もう一方の実行中のデータを消します。
- **ポート**：使われていないかを確かめるのは、`app` の `url` のポートだけです。
  1つのコマンドで複数のサーバーを起動するときは、ほかのポートが普段の開発用と重ならないことを、自分で確かめます。

専用のシミュレーターとエミュレーターは、1つのコンピューターに1台ずつです。設定を分けても、同じものを使うテストは同時に動かせません。

### アプリが使うサーバーも一緒に起動する

アプリが同じリポジトリの API サーバーを使うなら、アプリの設定の `app` にサーバーを書き、実行先から指します。

```js
// apps/mobile/anomalyhunt.config.mjs
app: {
  dev: { command: 'npm run dev -- --port 4891', url: 'http://127.0.0.1:4891/', cwd: '../web-a' },
},
targets: {
  ios:     { kind: 'ios-app',     app: 'dev', path: '…/App.app',       build: 'npm run build:ios:test' },
  android: { kind: 'android-app', app: 'dev', path: '…/app-debug.apk', build: 'npm run build:android:test' },
},
storage: customStorage({ /* storage.md */ }),
```

- サーバー、ビルド、アプリの順に始めます。`storage` と `services` の `env` は、そのすべてに渡ります。
- iOS と Android のアプリからも、`http://127.0.0.1:4891/` でこのサーバーにつながります。
- **接続先をビルドのときに埋め込むアプリは、テスト用の接続先でビルドします。** 実行のときに `env` を渡しても変わりません。
- アプリが本当にこのサーバーを使っているかは、**画面越しに**確かめます（[storage.md](storage.md#サーバーに保存するアプリそのものを動かす場合)）。
- Electron では、`start` と `t.open` に書いたページを、このサーバーから開きます。API だけのサーバーなら、どちらも使いません。

## 普段のデータを守るしくみ

| 種類 | 分け方 | 確かめ方 |
|---|---|---|
| `electron` | `--user-data-dir` でテスト専用のフォルダを渡す | 動いているアプリの `userData` が、そのフォルダかどうか |
| `electron` の `isolation: 'home'` | ホームフォルダを、テスト専用のものに差し替えて起動する | アプリの保存先・書類・ダウンロードなどが、すべてそのフォルダの中か。普段の保存場所のファイルが、起動の前から変わっていないか |
| `mac-app`・`linux-app` | ホームフォルダを、テスト専用のものに差し替えて起動する | 普段の保存場所のファイルが、起動の前から変わっていないか、開かれていないか |
| `windows-app` | ホームフォルダと `AppData` の場所を、テスト専用のものに差し替えて起動する | **起動する前に**、差し替えた環境で OS が答える保存先（`AppData`）が、テスト専用のものか。普段の保存場所のファイルと、アプリの名前のレジストリが、起動の前から変わっていないか、ファイルが開かれていないか。WebView2 の保存先が、テスト専用のものか |
| `ios-app`・`android-app` | 専用のシミュレーターとエミュレーター | 名前と識別番号 |

項目ごとに「確かめる → アプリを閉じる → 消す → 開き直す → もう一度確かめる」の順で進めます。
**確かめられなければ、何も消さずに中止します。** 次のアプリは中止になるので、製品側の対応を利用者に相談してください。

- Electron で、アプリが `app.setPath('userData', …)` を呼んでいる。`isolation: 'home'` にすると、製品を変えずに動かせることがあります。
- macOS のアプリで、App Sandbox が有効になっている。外したテスト用のビルドを作ります。
- Windows のアプリで、ホームフォルダを差し替えても、OS の答える保存先が変わらない。アプリの多くは、保存先を OS に尋ねるためです。この場合は、アプリを起動しません。Windows Server では、差し替えが効くことを確かめています。
- Windows のアプリで、`LocalLow`（Unity のゲームなどが使う場所）に、普段のデータがある。ここだけは、ホームフォルダを差し替えても変わらないので、アプリを起動しません。普段のデータがなければ起動し、そこに書かれたら中止します。
- Windows で、配布と同じ形の Electron を `isolation: 'home'` で動かしていて、`app.getPath('home')` などが普段の場所を指す。ソースからの起動なら、起動の前に変えられます。
- OS のアプリで、普段のアプリを開いたままにしている。閉じてからやり直します。
- OS のアプリで、普段のデータのファイルが多すぎる（5万個を超える）。別の `identifier` を付けたテスト用のビルドを作ります。

### Electron をホームごと分ける

`app.setPath` で保存先を決めるアプリや、書類フォルダにも保存するアプリでは、`isolation: 'home'` を書きます。

```js
desktop: { kind: 'electron', isolation: 'home' },
```

- `prepare` と `seed` には、このホームフォルダの場所が `appDir` として渡ります。書類は `path.join(appDir, 'Documents')` です。
  既定の `'userData'` では、`appDir` は `userData` のフォルダです。
- macOS のキーチェーンと、Linux の鍵の保管場所（キーリング）の代わりに、その場限りのもの（`--use-mock-keychain`・`--password-store=basic`）を使います。`safeStorage` は動きますが、本物のキーチェーンは試せません。
- 一時フォルダ（`temp`）は差し替えません。そこに残るデータは、項目の間で消えません。
- 保存先を絶対パスで決めているアプリでは、確かめられずに中止します。
- 普段の保存場所は、`package.json` の `productName` と `name` で見分けます。どちらもないと、起動せずに中止します。

`mac-app`・`windows-app`・`linux-app` と、ホームごと分けた `electron` の普段の保存場所は、次の中の、識別子かアプリの名前が付いた場所です。

- macOS：`~/Library`
- Windows：`%APPDATA%`・`%LOCALAPPDATA%`・`LocalLow` と、レジストリの `HKEY_CURRENT_USER\Software`
- Linux：`~/.config`・`~/.local/share`・`~/.local/state`・`~/.cache` と、ホームフォルダの `.名前`

Windows と Linux では、名前の付け方が決まっていないため、起動の後にこの中に増えたフォルダも、書き換わったものとみなします。テスト中にほかのアプリを初めて起動すると、中止になることがあります。
**確かめるだけで、書き込みを止めるものではありません。**
最初の起動で書き換えられた分は、元に戻せません。別の `identifier` のビルドなら、普段のデータに届きません。

> **アプリの外に保存するものは、これだけでは守れません。** サーバー、データベース、書類フォルダ（ホームごと分けたときを除く）、macOS のキーチェーン、Windows の資格情報マネージャーと、`Software` の外のレジストリ、
> ほかのアプリと共有するフォルダを使うアプリでは、`appStorage` を使わず、[storage.md](storage.md) のとおりにテスト専用の接続先へ分けます。
> アプリは、確かめる前に一度起動します。起動しただけで外へ書き込むアプリでは、接続先の指定が効くことを先にコードで確かめてください。
