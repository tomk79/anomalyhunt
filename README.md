# anomalyhunt

画面を表示しながら自動で進み、**人が異変を探す** E2E テストです。

機能の正しさは自動で判定します。人は、進んでいく画面を眺めて、表示崩れ・ちらつき・不自然な動きを見つけます。
スクリーンショットの差分を比べるテストではありません。

- 操作パネルに、項番・いまの操作・期待する結果を表示します。1つのボタンで再生と一時停止を切り替えられ、速度の変更、コマ送りもできます。実行中は、どのアプリが手前にあっても、`⌥Space`（option＋スペース。Windows と Linux では `Ctrl+Alt+Space`）で一時停止と再生を切り替えられます。
- 次に押す場所を、製品の画面の上に枠で示します。製品のコードには何も入れません。
- 自動の判定で失敗したら、その画面で止まります。画面を出さずに最後まで進めることもできます（`--headless --keep-going`）。
- おかしいと思ったら「異変！」を押すと、画面と状況を手元に記録します。確認してから、Issue や修正の依頼につなげられます。
- 残した記録は、パネルの「記録の一覧」から開き直せます。メモの編集、削除、Issue や依頼文の作成ができます。
- テスト専用だと確かめられない接続先では、何も消さずに中止します。

## 動く環境

macOS・Windows・Linux と、Node.js 22.18 以上。動かすアプリの種類によって、次のものが要ります。

| 動かせるもの | 動かし方 | macOS | Windows | Linux |
|---|---|---|---|---|
| ウェブアプリ | Chrome の PC 表示・モバイル表示 | Google Chrome | Google Chrome | Google Chrome |
| ウェブアプリ | iOS シミュレーターの Safari | Xcode | － | － |
| Electron | ソースから起動、または配布と同じ形のもの | Xcode のコマンドラインツール | .NET Framework 4（始めから入っている） | Python 3 と AT-SPI |
| Tauri などの、その OS のアプリ | 実行ファイル（macOS は `.app`）を起動 | Xcode のコマンドラインツール | .NET Framework 4（始めから入っている） | Python 3 と AT-SPI |
| iOS のアプリ（Capacitor・React Native・ネイティブ） | 専用のシミュレーター | Xcode | － | － |
| Android のアプリ（同上） | 専用のエミュレーター | Android SDK と JDK | Android SDK と JDK | Android SDK と JDK |

- iOS は、macOS の上だけで動きます。シミュレーターが macOS にしかないためです。
- Linux は、X11 と Wayland のどちらの画面でも動きます。Wayland では、XWayland（GNOME・KDE・sway などに普通は入っています）を使います。ないときに変わることは、[実行先の選び方](guide/targets.md#linux-の画面)にあります。
- Windows では、GitHub Actions の Windows Server で、Chrome・Electron・`windows-app` を動かして確かめています。Windows 10・11 と、Android のアプリは、まだ確かめていません。
- 実機（手元の iPhone や Android 端末）には対応していません。

選び方と設定は、[実行先の選び方](guide/targets.md)にあります（`npx anomalyhunt guide targets` でも読めます）。

## 使い方

```sh
npm install --save-dev @tomk79/anomalyhunt
npx anomalyhunt doctor   # 準備と権限を確かめる
```

操作パネルには、プロジェクトに入っている `electron`（28 以降）を使います。なければ、npm が一緒に入れます。
最初の起動では、Electron 本体のダウンロードに時間がかかることがあります。

公開前の版は、git から直接入れられます（`npm install --save-dev github:tomk79/anomalyhunt#develop`）。導入のときに、自動でビルドします。npm 12 からは、git からの導入が既定で禁止されているので、`--allow-git=root` を付けてください。

設定とシナリオは、主に AI エージェントが書く想定です。エージェントには、次のように頼んでください。

> `npx anomalyhunt guide` で表示される説明書を読んで、このプロジェクトの異変探しテストを作ってください。

人が書く場合も、同じ[説明書](guide/README.md)が使えます。書き方の見本は [sample/](sample/) にあります。

設定とシナリオができたら、操作パネルを開いて始めます。

```sh
npx anomalyhunt
```

あとから機能を変えるエージェントもこのテストに気づけるように、説明書では、`AGENTS.md` や `CLAUDE.md` に
短い案内を書き足すよう頼んでいます。すでにテストがあるプロジェクトには、
[案内の文面](guide/README.md#次のエージェントへの案内を残す)を貼り付けてください（設定やシナリオの場所を変えているときは、文面も合わせます）。

### iOS シミュレーターを使う

```sh
npx anomalyhunt simulator create   # 専用のデバイス「Anomaly Hunt」を作る（省くと、始めるときに作るかを聞く）
npx anomalyhunt --view ios
```

専用のデバイスだけを使い、普段のシミュレーターには触れません。次の設定が必要です。

- システム設定 > プライバシーとセキュリティ > 画面収録とシステムオーディオ録音：使っているターミナルを許可
- Safari > 設定 > デベロッパ：「リモートオートメーションを許可」

### Electron・Tauri・モバイルのアプリを動かす

設定に `targets` を書くと、パネルの「実行先」で選べます。シナリオは、ウェブと同じ書き方です。

```sh
npx anomalyhunt emulator create        # Android を使う場合。専用のエミュレーターを作る（省くと、始めるときに作るかを聞く）
npx anomalyhunt doctor                 # 設定に書いた実行先に、足りないものを知らせる
npx anomalyhunt all --target android
```

普段のデータとは必ず分け、分けられたことを確かめられないアプリでは、何も消さずに中止します。

## サンプルで試す

```sh
git clone https://github.com/tomk79/anomalyhunt.git && cd anomalyhunt
npm install
npm run sample               # 下の4つを順に、全件動かす（どれかが失敗したら、そこで止まる）
npm run sample:web           # ウェブアプリの見本を、PC 幅の Chrome で動かす
npm run sample:mobile        # 同じ見本を、スマートフォン幅の Chrome で動かす
npm run sample:ios           # 同じ見本を、iOS シミュレーターの Safari で動かす
npm run sample:electron      # Electron の見本
npm run sample:broken        # わざと失敗させ、止まった画面と記録を見る
node dist/cli.js all --config sample/unsafe.config.mjs   # 接続先を確認できず、中止する
```

どれも、先に `npm run build` を済ませてから、本物の操作パネルを開きます。`sample` は、1つ終わるたびにパネルを閉じて次へ進みます。そのほかは、パネルを開いたまま待ちます。`--` の後ろに、項目やオプションを渡せます（`sample` には渡せません）。

```sh
npm run sample:web -- 1-2 --speed 0.5      # 1つの項目を、ゆっくり眺める
npm run sample:web -- --app built          # 組み立てた版で動かす
npm run sample:ios -- all --keep-going --speed max --exit   # 最後まで止まらずに動かし、かかった時間を見る
```

## 開発

- 設計: [docs/DESIGN.md](docs/DESIGN.md) ／ 判断の記録: [docs/QUESTIONS.md](docs/QUESTIONS.md)
- `npm test`（画面を使わない）、`npm run test:ui`・`test:browser`・`test:ios`（実際の画面を使う）
- `npm run test:mobile`（専用のシミュレーターとエミュレーターを使う）、`npm run test:desktop`（macOS のアプリ。本物のマウスとキーボードの入力を送るので、終わるまで Mac を操作しない）
- `npm run test:pc`（Windows か Linux の上で、PC アプリを動かす。同じく、終わるまで操作しない）、`npm run test:linux`（Docker の中の Linux で動かす。画面の種類は `test/linux/run.sh` で選べる）
- `npm run test:windows-build`（Windows の操作役がコンパイルできるかを、Docker で確かめる）

## ライセンス

[MIT](LICENSE)
