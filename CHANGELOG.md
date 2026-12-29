# 変更履歴

## 未リリース

### 導入
- **変更**：`electron` を `peerDependencies`（28 以降）に移した。プロジェクトに入っているものを使う。設定の `electron` で、本体の場所も指定できる
- `os` の指定を外した。`guide`・`list`・`check` は、macOS 以外でも動く

### 起動と条件
- Electron に、`electronArgs`（アプリの場所より前に置く引数）と、`isolation: 'home'`（ホームフォルダごと分ける）を追加
- 項目ごとの起動の条件（`launch`）と、Chrome の条件（`browser`：大きさ・タイムゾーン・配色・先に動かす処理・通信の差し替え）を追加
- `prepare` と `seed` に、アプリの保存場所（`appDir`）を渡す。`appStorage` に `seed` を追加
- 1つの項目で、アプリを複数動かせる（`instances`・`t.app`）

### 操作と判定
- 操作：`t.doubleTap`・`t.hover`・`t.rightClick`・`t.type`・`t.paste`・`t.swipe`・`t.draw`・`t.attach`・`t.dropFiles`・`t.window`・`t.setWindow`・`t.answerDialog`・`t.route`
- 判定：`t.seeInView`・`t.seeEnabled`・`t.seeDisabled`・`t.seeWindow`・`t.seeDialog`。どの判定にも `timeout` を渡せる
- 対象の指し方：`exact`（全体の一致）と `frame`（iframe の中）
- 最後の手段として、`t.evaluate` と `t.evaluateMain`
- 人の操作を待つ `t.byHand` と、項番を指定したときだけ動く `manual`
- モバイルの専用端末の、アプリの外を扱う `t.device`。ホーム画面にウィジェットを置いて押せる
- iOS シミュレーターの Safari でも、ダイアログへの答え・`iframe`・長押し・ドラッグ・払う・線・ファイル・`t.evaluate` を使える

- Android の配布用のアプリが保存したファイルも、Google Play のないシステムイメージの専用エミュレーターなら、`t.device.readFile` で読める
- **修正**：Android で、文字を選んだときに出る「コピー」などを押せないことがあった
- **変更**：Electron と macOS のアプリのウィンドウを、項目の始めに必ず左上へ動かすのをやめた。アプリが決めた位置のままにし、操作パネルの下や画面の外にはみ出すときだけ寄せる。`keepWindowPosition: true` で、まったく動かさない
- **修正**：iOS シミュレーターと Android エミュレーターのウィンドウが画面の外にはみ出していても、気づかずに進み、枠が見えなかった。はみ出していれば、見える位置へ動かす（「アクセシビリティ」の権限が要る。なければ中止して知らせる）。収まらないほど大きいときは、小さくするように知らせて中止する
- 権限がないときの直し方に、設定を開くコマンドと、「アプリごと終了して開き直すまで効かない」ことを書き添えた。`doctor` は、シミュレーターとエミュレーターの実行先で「アクセシビリティ」の権限がないと、注意を出す

### 進め方
- `--keep-going`・`--headless`・`--speed max`・`--no-build` を追加
- `emulator create` に、使うシステムイメージを書ける。省くと、同じ版では Google Play のないものを選ぶ
- 専用のシミュレーターやエミュレーターがないまま始めると、操作パネル（`--headless` を端末から動かしたときは端末）で作るかを聞き、認められたら作って続ける。断られたとき・作れなかったとき・答える人がいないとき（端末につながっておらず、`--headless`・`--exit`・`--keep-going` のどれかを付けた実行）は、作り方を添えて中止する
- 説明書に、ライブラリにない操作を自分のプロジェクトで補う手順（`guide recipes`）を追加
- 番号の 0 の付き方が違っても、項目を選べる（`3` で `03`）
- **変更**：`--speed` に使えない値を書くと、無視せずに知らせる
- **変更**：`t.restart` で開き直したウィンドウは動かさない

## 0.1.0 (2026-12-28)

- 初版リリース
