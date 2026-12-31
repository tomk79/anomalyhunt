# ライブラリにない操作を、自分のプロジェクトで補う

操作役にない機能でも、設定とシナリオの書き方で補えるものがあります。製品のコードは変えません。

| したいこと | 補い方 |
|---|---|
| iOS の Safari で、通信の差し替え・先に動かす処理 | [間に中継サーバーを置く](#ios-の-safari-で通信を差し替える) |
| iOS の Safari で、配色・文字の大きさ・画面の大きさ | [シミュレーターの設定を変える](#ios-の-safari-で表示の条件を変える) |
| モバイルのアプリへの貼り付け | [アプリの中でコピーして貼る](#モバイルのアプリに貼り付ける) |
| モバイルのアプリへファイルを渡す | [OS の選択画面から選ぶ](#モバイルのアプリにファイルを渡す) |
| Android で、ほかのアプリから共有されたときの形で開く | [専用のエミュレーターにコマンドを送る](#android-で共有されたときの形で開く) |
| モバイルのアプリの言語だけを変える | [起動の引数かコマンドで決める](#モバイルのアプリの言語だけを変える) |
| PC の OS のアプリへの貼り付け | [OS のクリップボードを使う](#pc-の-os-のアプリに貼り付ける) |
| iOS の写真に入れた画像を消す | [専用のシミュレーターを初期化する](#ios-の写真に入れた画像を消す) |
| `mac-app`・`windows-app`・`linux-app` を、使っている画面を占有せずに動かす | [別の画面で動かす](#os-のアプリを使っている画面の外で動かす) |

次のものは補えません。対応表に理由を書いて「テストしない」とするか、右の方法で確かめます。

| 補えないこと | 代わりの確かめ方 |
|---|---|
| iOS の Safari だけ、別のタイムゾーンにする（シミュレーターは Mac の設定に従う） | `chrome` の `browser.timezone` |
| `mac-app`・`windows-app`・`linux-app`・`ios-app`・`android-app` の画面へ、ファイルを落とす | ウェブの画面でもあるなら `chrome` の `t.dropFiles`。なければ、`t.byHand` で人に頼む |

## iOS の Safari で通信を差し替える

開発サーバーと Safari の間に、小さな中継サーバーを置きます。**証明書の差し替えは要りません。**
ページの先頭に処理を差し込み、外部への `fetch` と `XMLHttpRequest` も、中継サーバーへ向け直すためです。

`anomalyhunt/gateway.mjs` として保存します。

```js
import http from 'node:http';

const port = Number(process.env.GATEWAY_PORT), upstream = new URL(process.env.UPSTREAM);
let rules = { stubs: {}, init: '' };                          // 項目ごとに、prepare から差し替える

// 外部への通信を、ここへ向け直す。ページのコードより先に動く
const HOOK = `(() => {
  const to = (u) => { const a = new URL(u, location.href); return a.origin === location.origin || !/^http/.test(a.protocol) ? u : '/__out/' + encodeURIComponent(a.href); };
  const usual = window.fetch, open = XMLHttpRequest.prototype.open;
  window.fetch = (i, o) => i instanceof Request ? usual(new Request(to(i.url), i), o) : usual(to(String(i)), o);
  XMLHttpRequest.prototype.open = function (method, url, ...rest) { return open.call(this, method, to(String(url)), ...rest); };
})();`;
const read = async (stream) => { const all = []; for await (const d of stream) all.push(d); return Buffer.concat(all).toString(); };

const server = http.createServer(async (req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
  if (req.url === '/__rules') { rules = { stubs: {}, init: '', ...JSON.parse(await read(req)) }; return send(200, 'text/plain', 'ok'); }
  if (req.url === '/__init.js') return send(200, 'text/javascript; charset=utf-8', `${HOOK}\n${rules.init}`);

  const out = req.url.startsWith('/__out/') ? decodeURIComponent(req.url.slice(7)) : undefined;
  const hit = Object.entries(rules.stubs).find(([start]) => (out ?? req.url).startsWith(start))?.[1];
  if (hit === 'abort') return req.socket.destroy();
  if (hit) return send(hit.status ?? 200, 'application/json', JSON.stringify(hit.json));
  if (out) return send(599, 'text/plain; charset=utf-8', `答えを決めていない外部への通信です: ${out}`);

  const headers = { ...req.headers, 'accept-encoding': 'identity' };
  const next = http.request(new URL(req.url, upstream), { method: req.method, headers }, async (r) => {
    if (!r.headers['content-type']?.includes('text/html')) { res.writeHead(r.statusCode, r.headers); return r.pipe(res); }
    const { 'content-length': _length, ...rest } = r.headers; const html = await read(r);
    res.writeHead(r.statusCode, rest); res.end(html.replace(/<head[^>]*>/i, (m) => `${m}<script src="/__init.js"></script>`));
  });
  next.on('error', () => res.headersSent ? res.destroy() : send(502, 'text/plain', '')); req.pipe(next);
});
// 開発サーバーの自動更新（WebSocket）は、そのまま通す
server.on('upgrade', (req, socket, head) => {
  const next = http.request(new URL(req.url, upstream), { headers: req.headers });
  next.on('upgrade', (r, s, first) => {
    const lines = Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`); socket.write(first); s.write(head); s.pipe(socket).pipe(s);
    for (const [a, b] of [[s, socket], [socket, s]]) a.on('error', () => b.destroy());
  });
  next.on('error', () => socket.destroy()); next.end();
});
while (!await fetch(upstream).then(() => true, () => false)) await new Promise((r) => setTimeout(r, 200));   // 開発サーバーを待つ
server.listen(port, '127.0.0.1');
```

設定の `app` では、開発サーバーと中継サーバーを一緒に起動し、中継サーバーのほうを開きます。

```js
app: {
  dev: {
    command: 'npm run dev -- --port 4882 & node anomalyhunt/gateway.mjs', url: 'http://127.0.0.1:4881/',
    env: { GATEWAY_PORT: '4881', UPSTREAM: 'http://127.0.0.1:4882' },
  },
},
```

シナリオでは、`prepare` で条件を決めます。条件は次の項目にも残るので、**このサーバーを使うすべての項目に付けます。**

```js
const rules = (r = {}) => async ({ url }) => { await fetch(new URL('/__rules', url), { method: 'POST', body: JSON.stringify(r) }); };

item('5-1', '天気が出る', { prepare: rules({
  stubs: { 'https://api.example.com/weather': { json: { temp: 21 } }, '/api/notes': 'abort' },   // 書き出しが同じ URL に当たる
  init: `localStorage.setItem('tutorial', 'done')`,                                             // 文字で書く
}) }, async (t) => { /* … */ }),
item('5-2', 'いつもどおり', { prepare: rules() }, async (t) => { /* … */ }),
```

- 答えを決めていない外部への `fetch` と `XMLHttpRequest` は、本物へ送らずに 599 を返します。
- 画像・`sendBeacon`・外部への WebSocket・Web Worker の中の通信は、向け直せません。
- 接続先を環境変数で変えられるアプリなら、[stubs.md](stubs.md) の方法のほうが簡単です。どの実行先でも同じように使えます。

## iOS の Safari で表示の条件を変える

専用のシミュレーターの設定を、`prepare` で変えます。

```js
import { execFileSync } from 'node:child_process';
const look = (mode) => () => { execFileSync('xcrun', ['simctl', 'ui', 'Anomaly Hunt', 'appearance', mode]); };

item('5-3', '暗い配色で読める', { prepare: look('dark') }, async (t) => { /* … */ }),
item('5-4', '明るい配色で読める', { prepare: look('light') }, async (t) => { /* … */ }),
```

- 設定は次の項目にも残ります。どの項目でも、始めに決めます。
- 文字の大きさは `content_size`、コントラストは `increase_contrast` で変えられます（`xcrun simctl ui` で一覧が出ます）。
- 画面の大きさは、機種で決まります。専用のシミュレーターは名前で見分けるので、別の iPhone で作り直せます。
  `xcrun simctl delete "Anomaly Hunt"` の後に `xcrun simctl create "Anomaly Hunt" "iPhone 17e"`。使える機種は `xcrun simctl list devicetypes` で分かります（この作り直しは、まだ試していません）。

## モバイルのアプリに貼り付ける

OS のメニューを、人と同じように使います。端末の言語に合わせて文字を変えてください。

```js
const memo = { label: 'メモの内容' };
const [all, copy, paste] = t.env.view === 'ios-app' ? ['Select All', 'Copy', 'Paste'] : ['Select all', 'Copy', 'Paste'];
await t.fill(memo, '貼る文字'); await t.longPress(memo); await t.tap(all); await t.tap(copy);   // コピーする
await t.tap('追加');                                                                          // 欄を空に戻す
await t.tap(memo); await t.longPress(memo); await t.tap(paste); await t.seeValue(memo, '貼る文字');
```

- ほかのアプリからコピーするときは、`t.device.open` と `t.device.app` で、そのアプリを同じように操作します。
- 画面を出して動かすと、端末と Mac のクリップボードがつながっていることがあります。普段のクリップボードが書き換わりうることを、眺める人に伝えてください。
- `xcrun simctl pbcopy` は、画面を出さずに動かすと、端末に届かないことがあります。

## モバイルのアプリにファイルを渡す

`t.device.addFile` で端末に入れ、アプリの「添付」を押して、OS の選択画面を `t.tap` で操作します（[端末のほかの画面を使う](scenarios.md#端末のほかの画面を使う)）。
選択画面の文字と並びは OS の版で変わるので、通る項目は少なくします。

## Android で共有されたときの形で開く

専用のエミュレーターにだけ、コマンドを送ります。つないである実機や、ほかのエミュレーターには送りません。

```js
// emulator.mjs
import { execFileSync } from 'node:child_process';
const adb = (...args) => execFileSync(process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}/platform-tools/adb` : 'adb', args, { encoding: 'utf8' });
const quote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
export function android(...args) {
  const serial = adb('devices').split('\n').map((l) => l.split('\t')[0]).find((s) => s.startsWith('emulator-') && adb('-s', s, 'emu', 'avd', 'name').split('\n')[0].trim() === 'Anomaly_Hunt');
  if (!serial) throw new Error('専用のエミュレーターが見つかりません');
  return adb('-s', serial, 'shell', args.map(quote).join(' '));
}
```

```js
await t.step('ほかのアプリから「牛乳」を共有する', '新しいメモに「牛乳」が入っている', async () => {
  android('am', 'start', '-W', '-a', 'android.intent.action.SEND', '-t', 'text/plain', '--es', 'android.intent.extra.TEXT', '牛乳', '-p', 'com.example.memo');
  await t.seeValue({ label: 'メモの内容' }, '牛乳');
});
```

- アプリが共有を受け付けなければ、コマンドが失敗し、項目も失敗になります。
- これで確かめられるのは、アプリが受け取った後の動きです。共有先の一覧に出ることは、共有元のアプリを `t.device.app` で操作して確かめます。

## モバイルのアプリの言語だけを変える

端末の設定は変えません。アプリが、その言語に対応している必要があります。

**iOS** は、項目の `launch` に書きます。

```js
item('5-1', 'フランス語で表示する', { launch: { args: ['-AppleLanguages', '("fr")', '-AppleLocale', 'fr_FR'] } }, async (t) => { /* … */ });
```

引数が効くことは確かめましたが、翻訳を持つアプリの文字が変わることは、まだ確かめていません。ウィジェットや共有先の画面、ホーム画面から開き直したアプリには効きません。

**Android**（13 以上）は、上の `android` を使います。次の項目にも残るので、必ず元に戻します。

```js
const id = 'com.example.memo', speak = (locale) => android('cmd', 'locale', 'set-app-locales', id, '--locales', locale);
try { await t.step('アプリの言語をフランス語にする', 'ボタンがフランス語になる', async () => { speak('fr-FR'); await t.see('Ajouter'); }); }
finally { speak(''); }
```

## PC の OS のアプリに貼り付ける

OS のコマンドでクリップボードに入れ、`t.key('ControlOrMeta+V')` で貼り付けます。**普段使っているクリップボードを書き換えます。**
眺める人に知らせたうえで、`manual: true` と `attended: true` の項目にしてください。

```js
import { execFileSync } from 'node:child_process';
await t.tap({ label: 'メモの内容' });
execFileSync('pbcopy', { input: '貼る文字', env: { ...process.env, LANG: 'ja_JP.UTF-8' } });
await t.key('ControlOrMeta+V');
```

これは macOS の例です。Windows では `powershell -NoProfile -Command Set-Clipboard '貼る文字'`、Linux では `xclip -selection clipboard`（XWayland でも同じ）を使います。

元の中身を文字として控えて戻すことはできますが、画像や書式は失われます。この手順は、まだ試していません。

## iOS の写真に入れた画像を消す

専用のシミュレーターを初期化してから始めます。**名前を必ず書いてください。`all` と書くと、ほかのシミュレーターも消えます。**

```json
"scripts": {
  "anomalyhunt:clean": "xcrun simctl shutdown 'Anomaly Hunt'; xcrun simctl erase 'Anomaly Hunt' && anomalyhunt"
}
```

初期化した後の最初の起動は、いつもより時間がかかります。実行の途中（`prepare` など）では使えません。

## OS のアプリを、使っている画面の外で動かす

`mac-app`・`windows-app`・`linux-app` は本物のマウスとキーボードで操作するので、`--headless` では動きません。
**Linux** では、見えない画面を作って、その中で動かせます。ウィンドウの管理役（openbox など）も一緒に動かします。

```sh
xvfb-run -s '-screen 0 1920x1200x24' dbus-run-session -- sh -c 'openbox & npx anomalyhunt all --exit'
```

**Windows** では、別のコンピューターか仮想マシンに、画面のあるユーザーでログインして動かします。リモートデスクトップの接続を切ると画面がロックされ、操作できなくなります。

**macOS** で、手元の Mac を使いながら動かしたいときは、別の Mac か、macOS の仮想マシンで `npx anomalyhunt all --exit` を動かします。仮想マシンでは、まだ試していません。

- その Mac にログインし、画面のロックとスリープを切っておきます。
- コマンドを動かすアプリに、[権限](targets.md#3-準備)を付けます。
