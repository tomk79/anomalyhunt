# シナリオの書き方

## 形

1ファイルに1カテゴリを書き、`番号-名前.scenario.mjs` という名前にします。

```js
import { category, item } from '@tomk79/anomalyhunt';

export default category('4', 'メモの共有', [
  item('4-1', '共有リンクを作れる', async (t) => {
    await t.step('「共有」を押す', '共有の画面が開き、「リンクを作る」ボタンが見える', async () => {
      await t.tap({ role: 'button', name: '共有' });
      await t.see({ role: 'button', name: 'リンクを作る' });
    });
  }),
]);
```

`t.step(いまの操作, 期待する結果, 中身)` の最初の2つは、そのままパネルに出ます。**読むのはエンジニアとは限りません。**

| | よい | よくない |
|---|---|---|
| 操作 | 「追加」を押す | submit ボタンをクリック |
| 期待する結果 | 一覧の先頭に「牛乳を買う」が増え、入力欄が空に戻る | 正しく追加される |

- 期待する結果には、**目で見て確かめられること**を、場所と文言まで書きます。根拠は仕様です。コードから書き写しません。
- 1ステップには、操作を1つか2つと、その結果の判定を書きます。判定のないステップは、眺める人だけが頼りになります。
- 書いた期待のうち、機械で確かめられる部分は `see` などで必ず判定します。
- 待ち時間は書きません。操作の前後の間、枠、スクロールは、ライブラリが行います。

## 項番とカテゴリ

- カテゴリは `1`、項目は `1-1` の形です。項番は記録と対応表から参照されるので、**一度付けたら変えません**。
  途中に足すときは、末尾の番号を使います。削った番号は使い回しません。
- **1カテゴリは、「ふつう」の速度で3分程度**にします。眺める人の集中が続く長さです。
  目安は、1ステップ約10秒、1項目3〜5ステップ、1カテゴリ4〜6項目です。超えたらカテゴリを分けます。
- 分け方は、画面やコードの構成ではなく、使う人の目的に合わせます（例：「メモを書く」「メモを探す」）。
- 項目は、**単独で動く**ように書きます。項目ごとに保存先がリセットされるので、前の項目の結果は残りません。
  必要なデータは `storage` の `seed` か、項目の `prepare` で用意します。

```js
item('4-2', '共有を取り消せる', {
  start: '/notes/1',                 // 最初に開くページ。既定は '/'。モバイルのアプリでは 'myapp://notes/1' のような URL
  prepare: async ({ url, dir }) => { /* この項目だけのデータを用意する。60秒以内 */ },
  skipOn: ['pc'],                    // 対象外の表示方法（'pc'・'mobile'・'ios'）、targets に書いた実行先の名前、OS（'macos'・'windows'・'linux'）のどれか
  manual: true,                      // 項番を指定したときだけ動かす。全件の実行、ほかの項目と混ざったカテゴリの実行、パネルで前の行から続けて動かすときには含めない
  attended: true,                    // 画面を出しているときだけ動かす。--headless では、アプリを起動せずに対象外にする
  browser: { /* Chrome の条件 */ },  // 下の「項目ごとの条件」
  launch: { /* アプリの起動の条件 */ },
  instances: { /* 一緒に動かすアプリ */ },
}, async (t) => { /* … */ }),
```

### 項目ごとの条件

**Chrome** では、`browser` に表示の条件と、ページを開く前の準備を書けます。実行先（`targets` の `chrome`）にも同じものを書け、項目に書いたほうが優先されます。

```js
browser: {
  viewport: { width: 1024, height: 700 }, timezone: 'America/New_York', colorScheme: 'dark',
  init: () => { localStorage.setItem('tutorial', 'done'); },   // ページのコードより先に、ページの中で動く。外側の変数は使えない
  // 値を渡すとき： init: { run: (user) => { localStorage.setItem('user', user); }, arg: '花子' },
  routes: [                                                     // 先に書いたものが優先。項目のものを、実行先のものより先に見る
    { url: 'https://api.example.com/weather*', answer: { json: { temp: 21 } } },
    { url: /analytics/, answer: 'abort' },                      // 'abort' は通信の失敗、'pass' は本物へ通す。関数も書ける。画像などは { body: Buffer } で返せる
  ],
  failOn: { pageError: true, serverError: ['http://localhost:4000/**'] },   // 見た目が合っていても、失敗にするもの
},
```

`routes` は、**リダイレクト（302 など）の先には効きません。** 先のページも差し替えたいときは、[stubs.md](stubs.md#リダイレクトの先を、手元のスタブへ向ける)の方法を使います。

#### 裏で起きた例外と、サーバーの 5xx を失敗にする

画面が期待どおりに見えていても、裏で例外や 500 が起きていることがあります。`browser.failOn` に書くと、起きたときに動いていたステップの失敗になり、その画面で止まります。既定では、どちらも失敗にしません。

| 書き方 | 失敗にするもの |
|---|---|
| `pageError: true` | ページのスクリプトの、受け止められていない例外と Promise の失敗 |
| `serverError: true` | 5xx の応答。宛先は問わない |
| `serverError: ['http://localhost:4000/**', /\/api\//]` | その宛先の 5xx だけ。`*`・`**`・`{a,b}` の意味は `routes` の `url` と同じ。`http://…` か `**` で始める |

- ページそのものの 5xx も、`fetch` や画像の 5xx も対象です。4xx と、通信の失敗（つながらない）は対象にしません。
- **`routes` と `t.route` で返した 5xx は、数えません。** エラーの画面を確かめるために、わざと返すものだからです。`'pass'` で本物へ通したものは数えます。
- 本物のサーバーがわざと 5xx を返す項目や、例外を確かめる項目では、項目の `browser` で切ります：`browser: { failOn: { serverError: false } }`。書いたものだけが入れ替わり、`pageError` は実行先のままです。
- 失敗の理由には、例外の文か、状態・メソッド・URL が出ます。URL のクエリーの値は伏せます（パスは、そのまま出ます）。例外の文は、アプリが書いたまま出るので、URL のほかは伏せません。
- 遅れて届いたものは、そのときのステップか、項目の終わりの失敗になります。少し後で受け止められた Promise の失敗も、ブラウザが一度知らせてくるので、失敗になります。

**アプリそのもの**を動かす実行先では、`launch` に起動の条件を書けます。`env` は実行先のものに重ね、`args` と `electronArgs` は置き換えます。`t.restart()` でも同じ条件で開きます。

```js
launch: { env: { FEATURE_X: '1' }, args: ['--safe-mode'] },
```

その条件を使えない実行先では、始める前に中止して知らせます。`skipOn` に、実行先の名前を書いてください。

### 1つの項目で、アプリを複数動かす

```js
item('6-1', '片方で書いたものが、もう片方に届く', {
  instances: { 相手: { launch: { env: { USER_NAME: '花子' } } } },   // chrome・electron・mac-app で使える
  prepare: async ({ appDir, instances }) => { /* instances.相手.appDir と、instances.相手.dir */ },
}, async (t) => {
  const other = t.app('相手');                                       // t と同じ操作と判定を使える
  await t.step('こちらで「追加」を押す', '相手の一覧にも増える', async () => { await t.tap('追加'); await other.see('牛乳'); });
}),
```

- ブラウザのプロファイル、アプリの保存場所、起動の条件は、それぞれ別になります。`fileStorage` も、サーバーがなければ別のフォルダになります。
- サーバーを一緒に起動しているときと `customStorage` では、サーバー側の保存先は共通です。
- 名前には、文字・数字・`_`・`-` だけを使えます（保存先のフォルダの名前になるため）。
- 一緒に動かすアプリは、項目の途中で終わってもかまいません。次の項目では開き直します。
- 画面は横に分けて並べます。区画からはみ出すウィンドウは、縮めてから、区画の中へ寄せます（実行先に `keepWindowPosition: true` を書いたものは除く）。

## 対象の指し方

上から順に選びます。上ほど、人の見え方に近く、ウェブ以外でもそのまま使えます。

1. `{ role: 'button', name: '追加' }` — 役割と名前
2. `{ label: 'メモの内容' }` — 入力欄のラベル（なければプレースホルダー）
3. `{ text: '保存しました' }` — 見えている文字（一部の一致でよい）
4. `{ testId: 'note-list' }` — `data-testid`。名前のない部品だけに使う（アプリでの意味は[後述](#アプリで変わること)）
5. `{ css: '.note' }` — 最後の手段。ウェブと Electron だけで使え、`check` が注意を出す。Web Components の内側（shadow DOM）も探す

ウェブと Electron では、`article`（記事）・`complementary`（`<aside>`）・`region`（名前の付いた `<section>`）・`banner`・`contentinfo` なども、役割で指せます。

`exact: true` を足すと、名前・ラベル・文字を、一部ではなく全体の一致で探します：`{ text: '保存', exact: true }`

`iframe` の中は、`frame` で指します。iframe の `title`・`aria-label`・`name` か、URL の一部を書きます。ウェブと Electron で使えます。

```js
await t.tap({ frame: '決済フォーム', role: 'button', name: '支払う' });
await t.see({ frame: ['外側', '内側'], text: '完了' });   // 入れ子なら、外側から順に
```

文字列だけ（`t.tap('追加')`）でも指せます。同じものが複数あるときは `within` で範囲を絞ります。

```js
await t.tap({ role: 'button', name: '削除', within: { role: 'listitem', text: '牛乳を買う' } });
```

操作の対象は1つに決まる必要があります。複数あると失敗します。
`nth` を使うのは、並び順そのものを確かめるときと、文字が端末の言語で変わる OS のダイアログのボタンを指すときだけです。

## 使えるもの

| 操作 | 動き |
|---|---|
| `t.tap(対象)` `t.doubleTap(対象)` | 枠を出してから押す、続けて2回押す |
| `t.hover(対象)` `t.rightClick(対象)` | マウスを重ねる、右クリックする。開いたメニューは、続けて `t.tap` で押す。PC の画面だけ |
| `t.fill(対象, 文字, { secret })` | 中身を消してから1文字ずつ入れる。`secret: true` とパスワード欄の値は表示も記録もしない。伏せた後は、その項目の `t.seeValue` の失敗の理由にも、実際の値を出さない。日付・時刻・色・つまみの欄（`<input type="date">` など）では、`'2026-12-28'` や `'09:30'` のような値を、押さずにまとめて入れる（`interval` は効かない）。受け付けない値は、元のままにして失敗にする |
| `t.type(文字, { secret })` | 中身を消さずに、いまカーソルのある場所へ打つ。普通の入力欄だと確かめられなければ、値は伏せる。|
| `t.paste(文字)` `t.paste({ files })` | いまカーソルのある場所に貼り付ける。OS のクリップボードは使わない。ウェブと Electron だけ |
| `t.attach(対象, ファイル)` | ファイル選択欄か、それを開くボタンを押して、ファイルを渡す。ウェブと Electron だけ。iOS の Safari では、選択欄そのものか、そのラベルを指す |
| `t.dropFiles(対象, ファイル)` | 対象の上にファイルを落とす。ウェブと Electron だけ |
| `t.select(対象, 表示名)` | 選択欄から選ぶ。ウェブと Electron では、OS のメニューを開かずに値を変える |
| `t.open(パス)` `t.back()` `t.reload()` | ページの移動 |
| `t.scrollTo(対象)` | 見えるところまでスクロールする |
| `t.restart()` | アプリを終了して開き直す。保存したデータは残る。ウェブでは、項目の始めのページを開き直す |
| `t.longPress(対象, 秒)` `t.drag(どこから, どこへ)` | 長押し、ドラッグ。ドラッグの2つの対象は、同時に画面に収まる必要がある |
| `t.swipe(対象, 'left', 長さ)` | 対象の上から払う。向きは `up`・`down`・`left`・`right`。PC では、対象の文字が選ばれていると、払う代わりにドラッグ＆ドロップになる（人が操作しても同じ。Windows では、二度押しの後に起きやすい） |
| `t.draw(対象, [[0.1, 0.9], [0.5, 0.1]])` | 対象の中に、押したまま線を描く。点は、左上を `[0, 0]`、右下を `[1, 1]` とする割合 |
| `t.key('ControlOrMeta+S')` | キーを押す。`ControlOrMeta` は、macOS では Command、ほかの OS では Ctrl。`Shift+F5` のようなファンクションキーも使える。iOS の Safari では使えない。iOS のアプリは `Enter` だけ、Android は `Enter`・`Tab`・`Escape`・`Backspace`・`Space` だけ |
| `t.menu('ファイル', '保存')` | メニューバーから選ぶ。`electron` と `mac-app`・`windows-app`・`linux-app` だけ。名前には、`(&F)` のような印や、割り当てたキーを書かない。Electron では、選んだことがアプリに届くまで待ち、届かなければ失敗にする（コピーなど、OS が処理する項目は確かめられない）。macOS では、ソースから起動した Electron の、アプリ名のメニューも `'Electron'` になる |
| `t.window({ title, url, nth }, 呼び名)` | これから操作するウィンドウを選ぶ。`t.window()` で、手前のものに戻す。Electron だけ |
| `t.setWindow({ x, y, width, height })` | ウィンドウの位置と大きさを変える。Chrome の幅と高さは、表示領域の大きさ。モバイルと iOS の Safari では使えない |
| `t.answerDialog(答え)` | 次に開く `alert`・`confirm`・`prompt` への答えを、先に決める。`true`・`false` か、`prompt` への文字（Electron に `prompt` はない）。ウェブと Electron だけ |
| `t.route(URL, 答え)` | 途中から通信を差し替える。後から書いたものが優先。Chrome と Electron だけ。答えの関数の例外は、項目の失敗になる（項目の終わりに、最長1秒待って確かめる）。返さないままの答えは、読み込み中の表示を確かめるときに使えるので、失敗にしない |
| `t.setColorScheme('dark')` | 配色（ダークモード）を途中で切り替える。Chrome だけ |
| `t.newTab(操作, { name })` | 操作で開いた新しいタブを受け取る（[下](#新しいタブを操作する)）。Chrome だけ |
| `t.download(操作)` | 操作で始まったダウンロードを受け取る（[下](#ダウンロードしたファイルを確かめる)）。Chrome だけ |
| `t.watch(ミリ秒)` | 動きを見せるための間 |

ファイルの相対パスは、設定ファイルのフォルダが基準です。

`t.fill` と `t.type` には、次の指定も書けます。

- `{ interval: 120 }`：1文字ごとの間隔（ミリ秒）。`--speed` に関わらず、この間隔で打ちます。`--speed max` では文字の間がほとんどなくなり、人の打つ速さでは起きない不具合が出ることがあります。
- `{ secret: false }`：伏せる値ではないと分かっているとき。普通の入力欄だと確かめられない場所では、値が伏せられ、同じ文字が以後の表示でも「（伏せた値）」になります。検索の言葉などに使います。パスワード欄だと分かれば、書いても伏せます。分からないこともあるので、伏せるべき値には使わないでください。

| 判定 | 確かめること |
|---|---|
| `t.see(対象)` `t.notSee(対象)` | 見える・見えない |
| `t.seeValue(対象, 値)` | 入力欄の値。チェックは `'true'`・`'false'` |
| `t.seeUrl('/settings')` | いまのページの URL（[下](#url-を確かめる)）。ウェブと Electron だけ |
| `t.seeCount(対象, 数)` | 見えている数 |
| `t.seeInView(対象)` | スクロールしなくても、全体が画面の中に入っている |
| `t.seeEnabled(対象)` `t.seeDisabled(対象)` | 押せる状態か、無効になっている |
| `t.seeWindow({ x, y, width, height })` | ウィンドウの位置と大きさ。書いたものだけを比べる |
| `t.seeDialog(文言)` | `t.answerDialog` の答えで閉じたダイアログの文言。開いた順に確かめる。アプリが伏せた値の形を変えて（区切りを入れるなど）文言に含めると、失敗の理由に出る |
| `t.check(説明, 関数)` | 自由な判定。関数が `true` を返すまで待つ |

どの判定も、最後に `{ timeout: 30_000 }` を渡すと、その判定だけの制限時間になります。

### ダイアログに答える

```js
await t.answerDialog(true);                 // 開く操作の前に決める
await t.tap('削除');
await t.seeDialog('本当に削除しますか');
```

答えを決めていないダイアログが開いたときと、決めた答えが使われなかったときは、失敗になります。

### URL を確かめる

```js
await t.seeUrl('/settings');                 // パスの一致。? と # は、書いたときだけ比べる
await t.seeUrl('http://localhost:3000/a?x=1'); // ホスト名から比べる
await t.seeUrl(/\/items\/\d+$/);             // 正規表現は、URL 全体の中の一部と比べる
```

合うまで待ちます。合わなければ、いまの URL を出して失敗にします（クエリーの値は伏せます）。
見た目で分かることは、`t.see` で確かめてください。戻った先の画面が正しいかなど、見分けにくいときに使います。

### 新しいタブを操作する

```js
const guide = await t.newTab(() => t.tap({ role: 'link', name: '利用ガイド' }));
await guide.see({ role: 'heading', name: '利用ガイド' });   // t と同じ操作と判定を使える
await guide.close();                                         // 閉じると、元のタブが前に出る
await t.see('設定');
```

- `target="_blank"` のリンクと、`window.open`（大きさを決めた別のウィンドウも）で使えます。Cookie・`init`・`routes`・`failOn` は、元のタブと同じものが効きます。
- **`t.newTab` で受け取らずに開いたタブは、失敗になります。** 1回の操作で2つ以上開いたときも、2つ目からは失敗です。
- モバイル表示では、新しいタブの最初の読み込みだけ、画面の幅が広いまま始まります。読み込みのときに幅を見て分けるページでは、受け取った後に `await guide.reload()` を書いてください。
- 閉じ忘れたタブは、次の項目の前に閉じます。受け取ったタブでは `restart` を使えません。
- Electron の新しいウィンドウは、`t.window` で選びます。

### ダウンロードしたファイルを確かめる

```js
const file = await t.download(() => t.tap('書き出す'));
await t.check('3件が書き出されている', () => file.name === 'items.json' && JSON.parse(file.text()).items.length === 3);
```

- `name` は提案されたファイル名、`text()` は文字（既定は UTF-8。`text('shift_jis')` のようにも書ける）、`bytes` は中身（`Buffer`）です。
- サーバーの `Content-Disposition: attachment` でも、ページの中で作った Blob でも、新しいタブで開くリンクからでも使えます。
- 制限時間の中に始まらなければ、失敗です。始まった後は、届き終わるまで60秒（`timeout` がそれより長ければ、その時間）待ちます。
- ファイルは一時的な場所に届き、読んだらすぐに消します。普段のダウンロードのフォルダには残りません。

### 人に操作してもらう

生体認証や実物の機器など、自動ではできない操作は、`t.byHand` で人に頼みます。パネルに操作を示し、中の判定が満たされるまで待ちます（既定は5分）。

```js
await t.byHand('指紋で認証する', '「ようこそ」と表示される', () => t.see('ようこそ'), { timeout: 120_000 });
```

項目には `manual: true` と `attended: true` も書いてください。全件の実行が人を待って止まるのと、`--headless` で必ず失敗するのを防ぐためです。
カテゴリの項目がすべて `manual` なら、カテゴリの番号を指定するだけで、まとめて動かせます。

`t.byHand` を使わなくても、本物の OS の機能（通知、クリップボード、ほかのアプリと取り合うショートカットなど）に触れる項目には、`attended: true` を書きます。
`--headless` で動かしたときに、人の気づかないところで動き出すのを防ぐためです。

### 途中で対象外にする

動かしてみないと、確かめられるかが分からない項目は、`t.skip` で理由を残してやめます。結果は失敗ではなく「対象外」になり、理由は操作パネルと、実行の終わりのまとめに出ます。

```js
await t.step('カメラの一覧を開く', 'カメラの名前が並ぶ', async () => {
  const found = await t.evaluate('カメラを探す', () => navigator.mediaDevices.enumerateDevices().then((d) => d.some((x) => x.kind === 'videoinput')));
  if (!found) await t.skip('この Mac にはカメラがありません');
  // …
});
```

`prepare` の中では、引数の `skip` を使います：`prepare: ({ skip }) => { if (…) skip('理由'); }`

- 実行先で決まるなら、`t.skip` ではなく `skipOn` に書きます。
- **うまく動かないことを隠すために使わないでください。** 確かめられないのは環境のせいか、製品のせいかを、先に確かめます。

### 最後の手段: 処理を直接動かす

```js
const id = await t.evaluate('選択中の ID を読む', () => window.store.selectedId);            // ページの中（ウェブと Electron）
await t.evaluateMain('自動更新を始める', ({ app }) => { app.emit('update-ready'); });       // Electron のメインプロセス
```

- 関数の中では、外側の変数を使えません。値は3つ目の引数で渡します：`t.evaluate('…', (n) => n + 1, 2)`
- **画面の操作で同じことができるなら、使わないでください。** 人が眺めても、何が起きたか分かりません。`check` が注意を出します。

### 端末のほかの画面を使う

`ios-app` と `android-app` では、`t.device` で、アプリの外を扱えます。専用のシミュレーターとエミュレーターだけで動きます。

```js
await t.device.home();                                         // ホーム画面へ戻る
await t.device.app('home').tap('メモ帳');                      // ホーム画面を操作する
await t.device.addFile('./fixtures/cat.png');                  // 画像と動画は写真のアプリへ、ほかはファイルのアプリへ入れる
await t.device.open('com.apple.mobileslideshow');              // ほかのアプリを手前に出す
await t.device.app('com.apple.mobileslideshow', '写真').tap('共有');
await t.device.open();                                         // テスト対象に戻る（開き直しはしない）
const saved = await t.device.readFile('Documents/notes.json'); // アプリが保存したファイルを読む
```

アプリのウィジェットを、ホーム画面に置いて押せます。文字は端末の言語に合わせます。

```js
const home = t.device.app('home'); await t.device.home();

// iOS：アプリのアイコンを長押しし、大きさを選ぶ。置いた後に t.device.home() を呼ぶと、1ページ目へ移る
await home.longPress({ role: 'img', name: 'メモ帳', exact: true }, 1.2);
await home.tap({ role: 'button', name: '小型のウィジェット' }); await home.tap({ text: '今日のメモ' });

// iOS：2種類目からのウィジェットは、空いた所を長押しし、一覧から選ぶ
await home.longPress({ role: 'window', nth: 0 }, 1.5); await home.tap({ role: 'button', name: '編集' }); await home.tap({ role: 'button', name: 'ウィジェットを追加' });
await home.tap({ role: 'searchbox' }); await home.type('メモ帳'); await t.watch(2000);
await home.draw({ role: 'window', nth: 0 }, [[0.25, 0.3], [0.25, 0.3]]); await home.tap({ role: 'button', name: 'ウィジェットを追加' });
await home.tap({ role: 'button', name: '完了' }); await t.device.home(); // 並べ替えの状態を終える。終えるまで、ウィジェットの中の文字は読めない

// Android：空いた所を長押しし、一覧から選ぶ
await home.longPress({ text: 'Home', exact: true }, 1.2);
await home.tap({ text: 'Widgets', exact: true }); await home.fill({ role: 'textbox' }, 'メモ帳'); await home.tap({ text: 'メモ帳', exact: true });
await home.tap({ role: 'button', name: '今日のメモ' }); await home.tap({ role: 'button', name: 'Add' });
await t.device.home(); await home.tap('今日のメモ');
```

- `readFile` のパスは、アプリの保存場所の中の相対パスです。Android では、デバッグ用にビルドしたアプリで読めます。配布用のアプリも読むなら、[専用エミュレーターを作り直します](targets.md#android-の配布用のアプリが保存したファイルを読む)。iOS の App Group は `{ group: 'group.…' }` で指します。
- ほかのアプリとホーム画面の文字は、端末の言語と OS の版で変わります。そこを通る項目は少なくします。
- `t.device.home()` は、ホーム画面のほかのページから戻ると、1回目では直前に見ていたページが出ることがあります。1ページ目を開くには、2回呼びます。
- iOS の写真のアプリは、`addFile` で入れた写真の日時を、撮影日時がなければ、元のファイルの作成日時にします。上書きでは作成日時が変わらないので、日時で見分けるときは、消してから作り直します。
- Android で、アプリの画面が閉じてホーム画面などへ移ることを確かめるときは、`t.notSee` ではなく、移った先を見ます（例: `t.device.app('home').see(…)`）。アプリが手前にない間は、`t` では何も読めず、「ない」とも答えないためです。
- iOS のアプリで折れた線を描くこと・ウェブの画面の二度押し・ホーム画面の長押しには、Xcode の公開されていない機能を使います（Xcode 27.3 と iOS 26.5 で確認）。Xcode の更新で使えなくなったときは、その操作だけを、理由を示して失敗にします。
- iOS では、アイコンの長押しから置けるのは、アプリの1種類目のウィジェットだけです。一覧は、検索の欄を押すまで空のことがあります。検索で出た行は、OS が部品として伝えないので、名前では指せません。上の例のように、同じ点を2つ並べた `draw` で、位置を押します（iOS 26.5 で確認）。
- 置いたウィジェットは、次の項目の始めに消します。
- 入れたファイルは、次の項目の前と、終わるときに消します。同じ中身のファイルが元からあれば、それを使い、消しません。同じ名前で中身が違えば、上書きせずに失敗にします。**iOS の写真だけは外から消せないので、専用のシミュレーターに残ります**（[消し方](recipes.md#ios-の写真に入れた画像を消す)）。

`t.check` の関数は、確かめるだけにします。書き込みを入れると、停止した後に遅れて届き、次の項目のデータが変わることがあります。

伏せる値を入力した項目では、その値が画面に見えているときと、中を確かめられないもの（別のサイトの iframe、内側を公開しない Web Components、アプリによってはダイアログの後ろやほかのアプリの画面など）が見えているときに、「異変！」を押しても画像を残しません。伏せる欄に元から入っていた値も、同じように扱います。
伏せる値を入力していない項目では、確かめずに撮ります。また、画像・canvas・CSS の `content` に描かれた値は見つけられません。iOS では、内側を公開しない部品を見落とすこともあります。アプリそのものを動かすときは、`aria-hidden` や `inert` などで、読み上げの対象から外した部品も見つけられません。`t.step` の操作や期待する結果の文には、伏せたい値を書かないでください。

`t.env` で、いまの条件（`view`・`os`・`app`・`services`・`url`）が分かります。操作と判定は、必ず `t.step` の中に書きます。

`t.see` は「画面のどこかに描かれている」ことを確かめます。スクロールしないと見えない場所にあっても通ります。

## アプリで変わること

`targets` でアプリそのものを動かすときも、同じ書き方が使えます。違うところは次のとおりです。

- **OS のダイアログも、画面の中と同じように操作できます。** 開いている間は、後ろの部品を押せません。

  ```js
  await t.tap({ role: 'button', name: '削除' });
  await t.tap({ role: 'button', name: '削除する' });                       // アプリが文字を決めたボタン
  await t.tap({ role: 'button', within: { role: 'dialog' }, nth: 1 });    // 端末の言語で文字が変わるボタン（許可の確認など）
  ```

  ボタンの文字と並び順は、OS ごとに違うことがあります。実行先ごとに画面を見て確かめ、違うときは `t.env.view` か `t.env.os`（`macos`・`windows`・`linux`）で分けます。ファイルの保存や選択のダイアログは、部品の名前も OS ごとに違います。ファイル名の欄は、macOS では `{ testId: 'saveAsNameTextField' }`、Windows では `{ testId: '1001' }`、Linux（GTK）では `{ label: 'Name' }`（OS の言語で変わる）です。
- **`role` と `name` は、読み上げの情報から決まります。** 見つからないときは、製品に読み上げの名前が付いていない可能性があります。
  それ自体が使いにくさなので、利用者に伝えます。テストのためだけに製品を変えません。
- React Native の行には `role: 'listitem'` が付きません。1行の中を指すときは、行の `testID` を使います：`within: { testId: 'note-1' }`
- `testId` が指すものは、次のとおりです。iOS の WebView（Capacitor など）では使えません。

  | 実行先 | 指すもの |
  |---|---|
  | Electron | `data-testid` |
  | iOS のアプリ | `accessibilityIdentifier`（React Native の `testID`） |
  | Android のアプリ | リソース ID（`:id/` の後ろ）。WebView の中では HTML の `id` |
  | macOS のアプリ | `accessibilityIdentifier`。WebView の中では HTML の `id` |
  | Windows のアプリ | `AutomationId`。WebView2 の中では HTML の `id` |
  | Linux のアプリ | 部品の `id`（GTK 4 の `accessible-id` など）。WebKitGTK の中では HTML の `id` |

- PC アプリの、ファイルの保存や選択のダイアログにも `t.fill` で入力できます。`t.key` は届かないので、ボタンを `t.tap` で押します。
- `t.select` は、選択欄を本当に開いて選びます（Electron の画面の中を除く）。
- `t.open` と `start` に書けるのは、Electron で開発サーバーを使うときのページと、モバイルのアプリが受け付ける URL だけです。
- `t.back()` は、Android では「戻る」ボタンです。iOS と、PC の OS のアプリでは使えません。画面の中の戻るボタンを `t.tap` で押します。
- `t.reload()` は、Electron だけで使えます。ほかのアプリでは `t.restart()` を使います。
- 長い一覧で、まだ画面に現れていない行は `t.scrollTo` で探します。
- Electron でウィンドウが複数あるときは、見えているもののうち、最後に開いたか、手前に来たものを動かします。決めた相手を動かすときは、`t.window` で選びます。
- Electron では、起動の画面（スプラッシュ）からいつもの画面へ替わる間など、ウィンドウが1つもないときは、判定の制限時間まで待ちます。
- `t.restart()` で開き直したウィンドウは動かしません。前の位置に戻るかを、`t.seeWindow` で確かめられます。

## できないこと

★ の付いたものは、[recipes.md](recipes.md) の手順で、自分のプロジェクトで補えます。

- ウェブ：OS のメニューとダイアログ。iOS の Safari では、項目ごとの条件（`browser`）★・`t.route` ★・`t.key`・`t.newTab`・`t.download` も使えません
- Electron での `t.download` と、`browser`（`failOn` を含む）
- アプリそのもの（`mac-app`・`windows-app`・`linux-app`・`ios-app`・`android-app`）：処理を動かすこと（`t.evaluate`）
- 署名していない開発用の Electron での、macOS の通知（OS が通知を出さないことがあります）。署名したビルドを `path` に書いて確かめます
- 2本指の操作、PC でのアプリの外（通知センター、メニューバーのアイコン、ほかのアプリ）の操作
- アプリそのもの（`mac-app`・`windows-app`・`linux-app`・`ios-app`・`android-app`）への、`t.attach` ★・`t.dropFiles`・`t.paste` ★。OS のファイル選択の画面は、`t.tap` で操作できます
- Android で、設定やブラウザなど、ほかのアプリの画面へ移った後の、`t` での操作と判定（`t.device.app` を使います）。許可・共有・ファイル選択など、OS がアプリの上に出す画面は、`t` で操作できます
- iOS のアプリの WebView（Capacitor など）で、ページの一部だけがスクロールする区画（CSS の `overflow`）に隠れているかどうかの判定。
  OS が区画の範囲を伝えないので、画面の中の位置にあれば、見えているとみなします。隠れている部品は、先に `t.drag` で区画を送ってから操作してください
- iOS のアプリで、入力欄の値がプレースホルダーと同じかどうかの判定。OS が区別しないので、空として読みます
- 生体認証、カメラなど、シミュレーターとエミュレーターにない機能
- iOS シミュレーターの Safari では、`keydown`・日本語の変換・ソフトウェアキーボードの表示が再現されません。
  また、ページを大きくスクロールした後のタップ、払う動き、`touch-action` でスクロールを止めていない場所の線とドラッグは、ページの中で発生させたイベントになります。動きは製品に伝わりますが、ページ自体は送られません。
  新しいウィンドウを開くなど、利用者の操作を条件とする機能が動かないことがあります。
- Android のアプリでは、入力はキーを1つずつ押すのではなく、欄の中身を1文字ずつ伸ばす形になります。キーを押したときだけ動く処理は試せません。
  `t.type` で打つ間だけ、端末のキーボードを専用のものに切り替えます。その間、画面のキーボードは消えます。
- iOS のウィジェットの一覧で、検索して出た行を名前で指すこと（位置で押します。[端末のほかの画面を使う](#端末のほかの画面を使う)）

補えないものが要る機能は、対応表に理由を書いて「テストしない」とします。
