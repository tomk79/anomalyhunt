# 外部サービスの切り替えと、スタブ

決済・メール・天気などの外部サービスは、次の2つを用意し、実行するときに選べるようにします。

- **テスト用の本物の環境**（サンドボックス）：本物の応答を確かめられる。通信と契約が要る
- **ローカルの代替**（スタブ）：いつでも同じ結果になる。本物との違いには気づけない

```js
services: {
  payment: {
    sandbox: { title: 'テスト用の環境', env: { PAY_URL: 'https://sandbox.example.com', PAY_KEY: process.env.PAY_SANDBOX_KEY ?? '' } },
    local: {
      title: 'ローカルの代替',
      start: startPaymentStub,
      replaces: '決済の申し込みと、結果の通知',                 // 必須：置き換えた範囲
      notCovered: '本人確認の画面、通信の遅れ、金額の上限の判定',   // 必須：確かめられないこと
    },
  },
},
```

パネルか `--service payment=sandbox` で選びます。最初に書いたものが既定です。
**本番の環境は、選択肢に入れません。** 鍵は設定ファイルに書かず、環境変数から読みます。

## スタブの作り方

```js
import { createServer } from 'node:http';

async function startPaymentStub() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'succeeded' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));  // 空いているポートを使う
  return {
    env: { PAY_URL: `http://127.0.0.1:${server.address().port}` },          // アプリへ渡す
    stop: () => { server.closeAllConnections(); server.close(); },          // 終わるときに呼ばれる
  };
}
```

- 応答は、想像ではなく、外部サービスの**公式の仕様**か、テスト用の環境で実際に受け取ったものから作ります。
- 置き換えるのは、外部との境目だけです。製品の中の処理をスタブにすると、確かめたいものがなくなります。
- 断られる場合（残高不足、時間切れなど）も返せるようにし、入力の値で切り替えます。
- スタブは毎回同じ応答を返すようにします。日付や乱数を使うと、眺める人が異変と見分けられません。

## リダイレクトの先を、手元のスタブへ向ける

外部のログインや決済の画面へ、製品のサーバーが 302 などで送るとき、`browser.routes` ではその先を差し替えられません。`routes` が効くのは、リダイレクトの前の、最初の通信だけです。
Chrome の起動の引数で、ホスト名ごと手元へ向けます。

```js
targets: {
  web: {
    kind: 'chrome', app: 'dev',
    // 代役のほかは、手元にしかつながらなくする。書いた順ではなく、EXCLUDE がいつも優先される
    chromeArgs: ['--host-resolver-rules=MAP partner.example.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  },
},
```

- 規則は、**1つの引数に、コンマで並べます。**
- 変わるのは、つなぐ先だけです。ポートは URL のままなので、製品の設定の URL に、スタブのポートを入れます（`http://partner.example.test:4010/`）。`MAP partner.example.test 127.0.0.1:4010` のように、ポートごと向けることもできます。
- `https` の宛先では、スタブにも正しい証明書が要ります。テストでは `http` の URL を使えるようにしておくほうが簡単です。
- 変わるのは、ブラウザからの通信だけです。製品のサーバーから外部への通信には効きません。上の `services` で向け直します。

## 置き換えた範囲の残し方

`replaces` と `notCovered` は必須です。書かないと起動しません。`npx anomalyhunt check` の結果に `△` で並びます。
`notCovered` に書いたことは、`sandbox` で同じ項目を動かすか、対応表の `notTested` に代わりの確かめ方を残します。

シナリオの判定が選んだ環境によって変わるときは、`t.env.services` で分けます。

```js
if (t.env.services.payment === 'local') await t.see({ text: '受付番号 0001' });
else await t.see({ text: '受付番号' });
```
