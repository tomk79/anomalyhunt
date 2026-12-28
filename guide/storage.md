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
- アプリそのものを `targets` で動かすときは、`seenByApp` の書き方が変わります（[後述](#サーバーに保存するアプリそのものを動かす場合)）。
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

初期データは `seed` で置けます。場所は `appDir` です（Electron と macOS のアプリ。モバイルでは使えません）。アプリ自身の保存場所を空にした後に呼ばれます。

```js
storage: appStorage({ reason: '…', seed: async ({ appDir }) => { await writeFile(path.join(appDir, 'notes.json'), '[]'); } }),
```

保存場所を分けることと、分けられたかの確認は、実行先ごとに自動で行います（[targets.md](targets.md#普段のデータを守るしくみ)）。
**サーバー、データベース、macOS のキーチェーンにも保存するアプリには使えません。** 書類フォルダにも保存するアプリでは、`mac-app` か、`isolation: 'home'` の `electron` のときだけ使えます。それ以外では、`customStorage` でテスト専用の接続先に分けます。

## サーバーに保存するアプリそのものを動かす場合

`targets` で動かすアプリがサーバーやデータベースに保存するなら、`customStorage` を使い、**アプリの画面に目印が出ているか**まで確かめます。

> **`ctx.url` だけで確かめないでください。** 分かるのは、ライブラリが起動したサーバーの保存先だけです。
> アプリが本番のサーバーにつながっていても確認を通り、シナリオの操作が本番に書き込まれます。

```js
seenByApp: async ({ url, marker, screen }) => {
  // 1. サーバーが、テスト専用の保存先を使っているか（サーバーを一緒に起動しないときは、省く）
  const { message } = await (await fetch(new URL('/api/notice', url))).json();
  if (message !== marker || !screen) return message;   // screen は、ブラウザで動かす実行先にはない
  // 2. アプリが、そのサーバーを使っているか
  if (await screen.shows(marker)) return marker;
  await screen.restart();                              // 前の項目が終わったときの画面なので、開き直す
  for (let i = 0; i < 10; i++) {
    if (await screen.shows(marker)) return marker;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return '目印が、アプリの画面に出ていない';
},
```

- 目印は、アプリが**サーバーから読んで、ログインの前から表示するもの**（お知らせの文など）に入れておきます。
  アプリの中に書かれた文字や、項目ごとに消えるログインの後の画面では、確かめられません。
- `screen.restart()` は、直前の項目の `start` の画面を開きます。`start` を書いた項目があれば、その画面にも目印が出る必要があります。
- 確認は、項目のたびに、リセットの前と、アプリを開き直した後の2回行います。接続先をアプリの中に保存していると、消したときに普段の接続先へ戻ることがあるためです。
  2回目の `screen.restart()` は、開き直したばかりなので何もしません。見えるまで待つ処理を、その後に書いておきます。
- `seenByApp` では、読むだけにします。何かを書き込むと、2回目の確認で、リセットした後のデータが変わります。
- 1回の確認は、10秒以内に終わらせます。超えると中止します。待つ処理には、必ず終わりを付けます。
- `screen` での確認は、アプリを起動した後になります。起動しただけで書き込むアプリでは、接続先が正しいことを先にコードで確かめます。
- 目印を出せる場所がないアプリでは、確認を省かず、利用者に相談します。

## どの場合でも

- Cookie・localStorage・IndexedDB と、アプリ自身の保存場所は、リセットのたびに自動で消えます。
- 項目の `prepare` と `seed` には、アプリの保存場所が `appDir` で渡ります（Electron と macOS のアプリ）。
- 項目の `instances` で一緒に動かすアプリにも `seed` が呼ばれ、`instance` に名前が渡ります。
- リセットは項目ごとに行われます。`seed` は短い時間で終わるようにします。
- アプリがデータをメモリに持ち続ける場合は、リセット後に読み直す作りかを確かめます。
