# anomalyhunt

画面を表示しながら自動で進み、**人が異変を探す** E2E テストです。

機能の正しさは自動で判定します。人は、進んでいく画面を眺めて、表示崩れ・ちらつき・不自然な動きを見つけます。
スクリーンショットの差分を比べるテストではありません。

- 操作パネルに、項番・いまの操作・期待する結果を表示します。1つのボタンで再生と一時停止を切り替えられ、速度の変更、コマ送りもできます。実行中は、どのアプリが手前にあっても、`⌥Space`（option＋スペース）で一時停止と再生を切り替えられます。
- 次に押す場所を、製品の画面の上に枠で示します。製品のコードには何も入れません。
- 自動の判定で失敗したら、その画面で止まります。画面を出さずに最後まで進めることもできます（`--headless --keep-going`）。
- おかしいと思ったら「異変！」を押すと、画面と状況を手元に記録します。確認してから、Issue や修正の依頼につなげられます。
- 残した記録は、パネルの「記録の一覧」から開き直せます。メモの編集、削除、Issue や依頼文の作成ができます。
- テスト専用だと確かめられない接続先では、何も消さずに中止します。

## 動く環境

macOS、Node.js 22.18 以上。動かすアプリの種類によって、次のものが要ります。

| 動かせるもの | 動かし方 | 要るもの |
|---|---|---|
| ウェブアプリ | Chrome の PC 表示・モバイル表示、iOS シミュレーターの Safari | Google Chrome（Safari は Xcode） |
| Electron | ソースから起動、または配布と同じ形の `.app` | Xcode のコマンドラインツール |
| Tauri などの macOS アプリ | `.app` を起動 | Xcode のコマンドラインツール |
| Capacitor・React Native・ネイティブの iOS アプリ | 専用のシミュレーター | Xcode |
| Capacitor・React Native・ネイティブの Android アプリ | 専用のエミュレーター | Android SDK と JDK |

Windows と Linux のアプリ、実機（手元の iPhone や Android 端末）には対応していません。
選び方と設定は、[実行先の選び方](guide/targets.md)にあります（`npx anomalyhunt guide targets` でも読めます）。

## 使い方

```sh
npm install --save-dev @tomk79/anomalyhunt
npx anomalyhunt doctor   # 準備と権限を確かめる
```

操作パネルには、プロジェクトに入っている `electron`（28 以降）を使います。なければ、npm が一緒に入れます。
最初の起動では、Electron 本体のダウンロードに時間がかかることがあります。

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
- `npm run test:mobile`（専用のシミュレーターとエミュレーターを使う）、`npm run test:desktop`（本物のマウスとキーボードの入力を送るので、終わるまで Mac を操作しない）

## ライセンス

[MIT](LICENSE)
