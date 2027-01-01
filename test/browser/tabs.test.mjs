import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { openChrome, pause, serve } from '../browser-helper.mjs';

const GUIDE = `<h1>利用ガイド</h1><script>first=[window.seed,Intl.DateTimeFormat().resolvedOptions().timeZone,document.cookie].join()</script><output id=f></output><script>f.textContent=first</script><label>検索<input></label><button onclick="o.textContent=document.querySelector('input').value+confirm('よいですか')">探す</button><output id=o></output><a href="/more" target=_blank>さらに</a><a href="/">次へ</a><button onclick="fetch('/fake').then(async r=>o.textContent=await r.text())">通信</button><button onclick="setTimeout(()=>close(),100)">自分で閉じる</button>`;
const PAGES = { '/': '<title>元</title><a href="/guide" target=_blank>利用ガイド</a><button onclick="window.open(\'/guide\',\'w\',\'width=520,height=420\')">小窓</button><button onclick="o.textContent=\'続き\'">続ける</button><output id=o></output><button>何もしない</button>', '/guide': GUIDE, '/more': '<h1>もっと</h1>' };
for (const headless of [true, false]) test(`新しいタブを操作し、閉じて元へ戻る（${headless ? '画面を出さない' : '画面を出す'}）`, async (t0) => {
  const { url } = await serve(t0, { ...PAGES, '/': (_q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'sid=7' }); r.end(PAGES['/']); } });
  const { s, step, t, ops, active } = await openChrome(t0, url, { headless, arrange: { timezone: 'America/New_York', init: { run: (v) => { window.seed = v; window.times = (window.times ?? 0) + 1; }, arg: '先に' }, routes: [{ url: '**/fake', answer: { body: '差し替え' } }] } });
  await step(async () => {
    const guide = await t.newTab(() => t.tap({ role: 'link', name: '利用ガイド' })); assert.notEqual(active(), s);
    await guide.see({ role: 'heading', name: '利用ガイド' }); await guide.seeUrl('/guide'); await guide.see('先に,America/New_York,sid=7');
    assert.equal(await guide.evaluate('回数', () => window.times), 1); await guide.reload(); assert.equal(await guide.evaluate('回数', () => window.times), 1, '開き直しても、1回だけ動く');
    await guide.answerDialog(true); await guide.fill({ label: '検索' }, 'あい'); await guide.tap('探す'); await guide.see('あいtrue'); await guide.tap('通信'); await guide.see('差し替え');
    // 枠の位置は、そのタブのもの
    if (!headless) { const [f] = await active().find({ any: '探す' }), a = await active().toScreen(f.rect), b = await s.toScreen(f.rect); if (a) assert.deepEqual(a, b, '同じウィンドウの中'); }
    const more = await guide.newTab(() => guide.tap('さらに'), { name: 'もっと見る' }); await more.see('もっと'); await more.close(); await guide.seeUrl('/guide');
    await guide.close(); await t.tap('続ける'); await t.see('続き'); await assert.rejects(guide.see('利用ガイド', { timeout: 200 }), /もう閉じています/); await assert.rejects(guide.restart(), /restart を使えません/); await guide.close();
  });
  assert.ok(ops.includes('［新しいタブ］「探す」を押す')); assert.ok(ops.includes('［新しいタブ・もっと見る］を閉じる')); await s.settle(); assert.equal(s.context.pages().length, 1);
});
test('大きさを決めて開いた別のウィンドウも操作でき、ひとりでに閉じてもよい', async (t0) => {
  const { url } = await serve(t0, PAGES); const { s, step, t, active } = await openChrome(t0, url, { headless: false });
  await step(async () => {
    const w = await t.newTab(() => t.tap('小窓'), { name: '小窓' }); await w.see('利用ガイド'); const b = await active().bounds(); if (!active().adrift) assert.equal(b.width, 520, 'Wayland に直につなぐときだけは、画面の側が大きさを決める'); assert.notEqual(active().windowId, s.windowId);
    const at = await active().toScreen({ x: 0, y: 0, width: 1, height: 1 }); if (at) assert.ok(at.x >= b.x && at.y > b.y && at.y < b.y + 200, JSON.stringify([at, b]));
    if (!active().adrift) { // 動かすのは、選んだウィンドウだけ
      const main = await s.bounds(); await w.setWindow({ x: 200, y: 160, width: 600, height: 400 }); await w.seeWindow({ x: 200, y: 160, width: 600, height: 400 }); assert.deepEqual(await s.bounds(), main);
    }
    if (!active().adrift) { // 題名が同じでも、選べる
      await w.evaluate('題名をそろえる', () => { document.title = '元'; }); await pause(300); const main = await s.bounds(); for (const to of [{ x: 260, y: 200 }, { x: 500, y: 420 }, { x: 10, y: 40 }]) { await w.setWindow(to); await w.seeWindow(to); assert.deepEqual(await s.bounds(), main); }
    }
    await w.tap('自分で閉じる'); await pause(500); await t.tap('続ける'); await t.see('続き'); await w.close();
  }); await s.settle();
});
test('モバイル表示の新しいタブも、同じ大きさで、指で操作する', async (t0) => {
  const { url } = await serve(t0, { '/': '<meta name=viewport content="width=device-width"><a href="/guide" target=_blank>開く</a>', '/guide': '<meta name=viewport content="width=device-width"><button ontouchstart="this.textContent=\'指 \'+innerWidth">触る</button>' });
  const { step, t } = await openChrome(t0, url, { view: 'mobile' }); await step(async () => { const x = await t.newTab(() => t.tap('開く')); await x.tap('触る'); await x.see('指 390'); await x.close(); });
});
test('受け取らないタブ・開かないタブは失敗にし、次へ持ち越さない', async (t0) => {
  const { url } = await serve(t0, { ...PAGES, '/broken': '<script>throw new Error("新しいタブの例外")</script>', '/b': '<a href="/broken" target=_blank>壊れた</a>' }); const { s, step, t } = await openChrome(t0, url, { arrange: { failOn: { pageError: true } } });
  await assert.rejects(step(() => t.newTab(() => t.tap('何もしない'), { timeout: 400 })), /新しいタブが開きません/);
  await step(async () => { await t.tap('利用ガイド'); await pause(600); }); await assert.rejects(s.settle(), /新しいタブが開きました（t\.newTab で/); await s.settle(); assert.equal(s.context.pages().length, 1);
  await assert.rejects(step(() => t.newTab(() => t.newTab(() => t.tap('利用ガイド')))), /t\.newTab は書けません/);
  // 閉じ忘れは、次の項目の前に閉じる。新しいタブの中の例外も、失敗になる
  await s.clearOwnData(); await s.arrange({ failOn: { pageError: true } }); await s.open(`${url}b`); await assert.rejects(step(async () => { await t.newTab(() => t.tap('壊れた')); await pause(300); }), /新しいタブの例外/); assert.equal(s.context.pages().length, 2);
  await s.clearOwnData(); await s.arrange(); assert.equal(s.context.pages().length, 1); await s.settle();
  await s.open(url); await step(async () => { const g = await t.newTab(() => t.tap('利用ガイド')); await g.tap('探す'); await pause(300); await assert.rejects(g.close(), /答えが決まっていない/); await t.tap('続ける'); });
});

const attach = (name, body) => (_q, r) => { r.writeHead(200, { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }); r.end(body); };
test('ダウンロードの名前と中身を確かめる。応答でも、ページの中で作ったものでも使える', async (t0) => {
  const { url } = await serve(t0, { '/': `<a href="/file">書き出す</a><a href="/file" target=_blank>別のタブで</a><button onclick="const a=document.createElement('a');a.href=window.URL.createObjectURL(new Blob([new Uint8Array([0,255,10])]));a.download='作った.bin';a.click()">作る</button><button>何もしない</button><a href="/cut">途切れる</a><button onclick="o.textContent='続き'">続ける</button><output id=o></output>`,
    '/file': attach('書き出し.json', '{"items":[1,2,3]}'), '/sjis': attach('a.csv', Buffer.from([0x93, 0xfa])), '/cut': (_q, r) => { r.writeHead(200, { 'content-disposition': 'attachment; filename="cut"', 'content-length': '100' }); r.write('abc'); setTimeout(() => r.destroy(), 200); } });
  const { s, step, t, ops } = await openChrome(t0, url); let where;
  await step(async () => {
    const original = s.awaitDownload.bind(s); s.awaitDownload = () => { const w = original(); return { ...w, file: async () => { where = await [...s.downloads][0].path(); s.awaitDownload = original; return w.file(); } }; };
    const a = await t.download(() => t.tap('書き出す')); assert.equal(a.name, '書き出し.json'); await t.check('中身が正しい', () => JSON.parse(a.text()).items.length === 3); await assert.rejects(readdir(where), { code: 'ENOENT' });
    const b = await t.download(() => t.tap('作る')); assert.equal(b.name, '作った.bin'); assert.deepEqual([...b.bytes], [0, 255, 10]);
    const c = await t.download(() => t.tap('別のタブで')); assert.equal(c.name, '書き出し.json'); await t.tap('続ける'); await t.see('続き');
    const d = await t.download(() => t.open('/sjis')); assert.equal(d.text('shift_jis'), '日');
  });
  await s.settle(); assert.equal(s.context.pages().length, 1); assert.ok(ops.includes('ダウンロードされた「書き出し.json」を受け取る'));
  await assert.rejects(step(() => t.download(() => t.tap('何もしない'), { timeout: 400 })), /ダウンロードが始まりません（0\.4 秒/); await assert.rejects(step(() => t.download(() => t.tap('途切れる'))), /途中で失敗しました/);
  // 受け取らなかったものも、次の項目の前に消す
  await s.clearOwnData(); await s.arrange(); await s.open(url); await step(async () => { await t.tap('書き出す'); await pause(500); }); await s.settle(); const [left] = s.downloads, file = await left.path(); await s.clearOwnData(); await pause(300); await assert.rejects(readdir(file), { code: 'ENOENT' });
});
test('ダウンロードとは別に開いた、空のタブは見のがさない。始まりの遅いダウンロードは待つ', async (t0) => {
  let slow = 1800;
  const { url } = await serve(t0, { '/': '<a href="/file">書き出す</a><a href="/slow" target=_blank>遅い</a><button onclick="const w=window.open(\'\');w.document.write(\'x\')">空</button><button onclick="window.open(\'\');location=\'/file\'">両方</button>', '/file': attach('a.txt', 'a'), '/slow': (q, r) => setTimeout(attach('遅い.txt', 'a'), slow, q, r) });
  const { s, step, t } = await openChrome(t0, url, { headless: false });
  await step(async () => { assert.equal((await t.download(() => t.tap('遅い'))).name, '遅い.txt'); }); await s.settle();
  await step(async () => { await t.download(() => t.tap('書き出す')); await t.tap('空'); await pause(1300); }); await assert.rejects(s.settle(), /新しいタブが開きました/);
  // 時間切れになった待ち受けが、次の項目を失敗にしない
  await s.clearOwnData(); await s.arrange(); await s.open(url); await assert.rejects(step(() => t.download(() => t.tap('遅い'), { timeout: 300 })), /始まりません/); await s.clearOwnData(); await s.arrange(); await s.open(url); await pause(2200); await s.settle(); assert.equal(s.context.pages().length, 1);
  // 閉じられないタブが残ったら、ウィンドウを作り直す
  const open = s.browser.newBrowserCDPSession.bind(s.browser); s.browser.newBrowserCDPSession = async () => { const c = await open(), send = c.send.bind(c); c.send = (m, a) => m === 'Target.closeTarget' ? Promise.reject(new Error('だめ')) : send(m, a); return c; };
  const before = s.context; slow = 6000; await s.open(url); await step(async () => { await t.tap('遅い'); }); await s.clearOwnData(); s.browser.newBrowserCDPSession = open; assert.notEqual(s.context, before); await s.arrange(); await s.open(url); await pause(1500); await s.settle(); assert.equal(s.context.pages().length, 1);
  await assert.rejects((async () => { await step(() => t.download(() => t.tap('両方'))); await s.settle(); })(), /新しいタブが開きました/); await s.clearOwnData(); await s.arrange(); await s.settle(); assert.equal(s.context.pages().length, 1);
});
test('使えないタイムゾーンは理由を示し、ウィンドウを残す。大きさと配色は、どのタブから変えてもそろう', async (t0) => {
  const { url } = await serve(t0, PAGES); const { s, step, t } = await openChrome(t0, url);
  for (const timezone of ['Nowhere/X', '+09:00']) { await assert.rejects(s.arrange({ timezone }), (e) => e.name === 'AbortError' && e.message.includes(`「${timezone}」は使えません`)); assert.ok(await s.alive()); }
  await s.arrange(); await s.open(url); const look = (x) => x.evaluate('見る', () => [innerWidth, matchMedia('(prefers-color-scheme: dark)').matches]);
  await step(async () => { const g = await t.newTab(() => t.tap('利用ガイド')); await g.setWindow({ width: 700, height: 500 }); await g.setColorScheme('dark'); assert.deepEqual(await look(g), [700, true]); await g.close(); assert.deepEqual(await look(t), [700, true]); });
  // 実行先や項目で決めた大きさも、新しいタブに効く。大きさを決めて開いたウィンドウは、そのまま
  await s.clearOwnData(); await s.arrange({ viewport: { width: 640, height: 480 } }); await s.open(url); await step(async () => { const g = await t.newTab(() => t.tap('利用ガイド')); assert.equal((await look(g))[0], 640); await g.close(); const w = await t.newTab(() => t.tap('小窓')); assert.equal((await look(w))[0], 520); await w.close(); });
  // 受け取ったタブの操作でも、ほかのタブが開いたことに気づき、手前のタブは変えない
  await assert.rejects(step(async () => { const g = await t.newTab(() => t.tap('利用ガイド')); await g.tap('さらに'); await pause(600); assert.equal(await g.evaluate('見る', () => document.visibilityState), 'visible'); await g.see('利用ガイド'); }), /新しいタブが開きました/);
});
test('ダウンロードを待つ間に開いた、ページのあるタブは、失敗として知らせる', async (t0) => {
  const { url } = await serve(t0, { '/': '<button onclick="window.open(\'/more\');location=\'/file\'">両方</button>', '/more': '<h1>x</h1>', '/file': attach('a.txt', 'a') }); const { s, step, t } = await openChrome(t0, url);
  await assert.rejects((async () => { await step(async () => { await t.download(() => t.tap('両方')); await pause(1300); }); await s.settle(); })(), /新しいタブが開きました/);
});
