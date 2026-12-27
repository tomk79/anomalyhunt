# テスト専用のストレージとリセット

リセットは、保存先の中身を消します。**普段のデータを消さないことが、何よりも優先されます。**

ライブラリは、リセットのたびに次の2つを確かめ、どちらかでも一致しなければ、何も消さずに中止します。

1. `readMarker` — 保存先を**直接**読んだときの、テスト専用の目印
2. `seenByApp` — **動いているアプリ越しに**読んだときの、同じ目印

2つ目が要るのは、アプリが設定の間違いで普段の保存先につながっていても、1つ目だけでは気づけないためです。

> **確認の関数に、固定の値や `ctx.marker` をそのまま返させないでください。** 必ず実際に読んだ値を返します。
> 読めないときは、例外のままでかまいません。中止されます。

## 用意のしかた

- 普段用とは別の、テスト専用の保存先を新しく作ります。普段のものを写して使い回しません。
- 本番や、ほかの人と共有する環境を指定しません。
- アプリには、環境変数などで保存先を渡します。アプリが環境変数を読まない作りなら、利用者に相談します。
- アプリは起動しただけで、データの移行などの書き込みをすることがあります。目印の確認は起動の後になるので、
  保存先の指定が確かに効くことを、先にコードと設定で確かめておきます。

## ファイルに保存するアプリ — `fileStorage`

`.anomalyhunt/storage/` の中に、専用のフォルダと目印を自動で作ります。`readMarker` とリセットは用意済みです。

```js
storage: fileStorage({
  env: 'DATA_DIR',   // 専用フォルダのパスを、この環境変数でアプリへ渡す
  seenByApp: async ({ url, dir, marker }) => {
    // 専用フォルダに目印入りのデータを置き、アプリの API から読めるかを確かめる
    await writeFile(path.join(dir, 'notes.json'), JSON.stringify([{ id: 'x', text: marker }]));
    const notes = await (await fetch(new URL('/api/notes', url))).json();
    return notes[0]?.text;
  },
  seed: async ({ dir }) => { /* リセット後の初期データを置く */ },
}),
```

アプリに保存先のパスを答える機能があれば、`seenByApp` でそのパスを返してもかまいません。
`seenByApp` が書き込んでよいのは、`dir` の中だけです。

## データベースなど — `customStorage`

```js
storage: customStorage({
  name: 'テスト用 PostgreSQL',
  marker: 'anomalyhunt-test-only:myapp',           // この書き出しで始める
  env: { DATABASE_URL: TEST_URL },                 // アプリへ渡す
  readMarker: async () => (await db.query('SELECT value FROM anomalyhunt_marker')).rows[0]?.value,
  seenByApp: async ({ url, marker }) => {
    // アプリの普段の機能で読めるデータ（例：利用者の表示名）に、同じ目印を入れておく
    return (await (await fetch(new URL('/api/users/test-user', url))).json()).displayName;
  },
  reset: async () => { /* 目印を残して、初期状態へ戻す */ },
}),
```

- 目印は、**テスト専用の保存先を作るときに、手作業で一度だけ**入れます。
  `readMarker`・`reset`・起動の処理の中で目印を作ると、どの保存先でも「テスト専用」になってしまいます。
- `reset` は目印を消さないようにします。消すと、次の確認で中止されます。
- `reset` の中では、`TEST_URL` のようにテスト専用の接続先を直接使います。普段の設定ファイルから読み込みません。
- `reset` は60秒以内に終わるようにします。`fileStorage` の `seed` も同じです。
  超えると中止し、その処理が本当に終わるまで、次の実行を始めません。
- リセットか `prepare` の途中でコマンドが終わると、`.anomalyhunt/unfinished` が残り、次の起動は中止します。
  外部の処理が残っていないことを確かめてから、人がこのファイルを削除してください。エージェントが確認なしに消してはいけません。
- 別のコマンドで戻すときは、そのコマンドが終わるまで待ってから `reset` を終えます。
- `reset` と `prepare` が**例外で終わったときは、処理も終わったとみなします**（印は残りません）。
  通信が切れても相手の側で処理が続くものは、続いていないことを相手に問い合わせてから、例外にしてください。

## ブラウザの中だけに保存するアプリ — `browserStorage`

```js
storage: browserStorage({ reason: 'サーバーは静的なファイルを配るだけで、何も保存しない' }),
```

ブラウザは使い捨てのプロファイル、iOS は専用のシミュレーターで動くので、普段のデータとは分かれています。
**API などでサーバー側に書き込むアプリには使えません。**

## アプリ自身の保存場所だけを使うアプリ — `appStorage`

`targets` で、Electron・Tauri・モバイルのアプリそのものを動かすときに使います。

```js
storage: appStorage({ reason: 'userData の中だけに保存し、サーバーとは通信しない' }),
```

保存場所を分けることと、分けられたかの確認は、実行先ごとに自動で行います（[targets.md](targets.md#普段のデータを守るしくみ)）。
**サーバー、データベース、書類フォルダ、macOS のキーチェーンにも保存するアプリには使えません。** `customStorage` でテスト専用の接続先に分けます。

サーバーのないアプリの `customStorage` では、`seenByApp` で `ctx.url` を使えません。代わりに、画面に目印が出ているかを確かめます。

```js
seenByApp: async ({ marker, screen }) => (await screen.shows(marker)) ? marker : undefined,   // 起動した後に確かめる。screen.restart() で開き直すこともできる
```

## どの場合でも

- Cookie・localStorage・IndexedDB と、アプリ自身の保存場所は、リセットのたびに自動で消えます。
- リセットは項目ごとに行われます。`seed` は短い時間で終わるようにします。
- アプリがデータをメモリに持ち続ける場合は、リセット後に読み直す作りかを確かめます。
