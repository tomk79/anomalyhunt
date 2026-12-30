import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { browserStorage, category, item } from '../../dist/index.js';
import { fakeUi, freePort, makeSession, tempDir } from '../helper.mjs';

const PAGE = `<!doctype html><meta charset="utf-8"><title>道具</title>
<label>日付<input type="date" id="d"></label><label>日時<input type="datetime-local" id="dt"></label><label>時刻<input type="time" id="tm"></label><label>色<input type="color" id="c"></label><label>大きさ<input type="range" min="0" max="10" id="r"></label><label>名前<input id="n"></label><label>音量<input type="range" id="v"><input type="number" id="vn" aria-label="音量の数"></label><label>固定<input type="date" id="ro" readonly value="2026-01-01"></label><label>使えない日<input type="date" id="no" disabled value="2026-01-01"></label><fieldset disabled><label>使えない色<input type="color" id="nc" value="#112233"></label></fieldset><label>合言葉<input type="password" id="p"></label>
<header>全体の見出し</header><main><article><header>記事の中の見出し</header>牛乳を買う</article><section aria-label="今日">パン</section></main><aside>補足です</aside>
<p id="log"></p><p id="scheme"></p><p id="given"></p><x-box></x-box>
<button onclick="fetch('/ask').then(r=>r.arrayBuffer()).then(b=>{log.textContent='届いた '+[...new Uint8Array(b)].join()})">尋ねる</button>
<script>
customElements.define('x-box', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<div class="inner"><button class="deep">奥のボタン</button></div>'; } });
let last = 0; n.addEventListener('beforeinput', () => { const now = performance.now(); if (last) (window.gaps ??= []).push(now - last); last = now; });
const m = matchMedia('(prefers-color-scheme: dark)'); const show = () => { scheme.textContent = m.matches ? '暗い画面' : '明るい画面'; }; show(); m.addEventListener('change', show);
given.textContent = '受け取った ' + (window.who ?? 'なし');
for (const e of document.querySelectorAll('input')) for (const k of ['input', 'change']) e.addEventListener(k, () => { (window.heard ??= []).push(e.id + ':' + k + ':' + e.value); if (k === 'change') log.textContent = e.id + '=' + e.value; });
</script>`;
async function hunt(t, options, run) {
  let s; t.after(() => s?.close()); const dir = await tempDir(t), port = await freePort(); const url = `http://127.0.0.1:${port}/`; await writeFile(path.join(dir, 'page.html'), PAGE);
  await writeFile(path.join(dir, 'server.cjs'), `require('http').createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(require('fs').readFileSync('page.html')); }).listen(${port}, '127.0.0.1');`);
  const ui = fakeUi(); s = makeSession({ dir, categories: [category('1', 'c', [item('1-1', 'x', options, (c) => c.step('a', 'b', () => run(c)))])], config: { name: 'x', app: { dev: { command: 'node server.cjs', url } }, storage: browserStorage({ reason: 'x' }), timeout: 3000 } }, ui, {}, { createSurface: () => new ChromiumSurface('pc') }, { headless: true, keepGoing: true });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await s.done(); assert.equal(s.reports.get('1-1')?.result, 'passed', s.state.problem?.message ?? s.reports.get('1-1')?.message); return ui;
}
test('日付や色の欄には、値をまとめて入れる。書き方が違えば、製品に知らせず、元のままにして失敗にする', async (t) => {
  await hunt(t, {}, async (c) => {
    for (const [label, id, value, got = value] of [['日付', 'd', '2026-12-28'], ['日時', 'dt', '2026-12-28T09:30'], ['時刻', 'tm', '09:30'], ['色', 'c', '#FF8800', '#ff8800'], ['大きさ', 'r', '7']]) { await c.fill({ label }, value); await c.seeValue({ label }, got); await c.see(`${id}=${got}`); }
    await c.evaluate('記録を空にする', () => { window.heard = []; }); await assert.rejects(c.fill({ label: '日付' }, '12月28日'), /書き方: 2026-12-28/); await assert.rejects(c.fill({ label: '色' }, '赤'), /書き方: #ff8800/); await assert.rejects(c.fill({ label: '大きさ' }, '99'), /選べる範囲/); await assert.rejects(c.fill({ label: '固定' }, '2026-12-28'), /書き換えられない/);
    await assert.rejects(c.fill('使えない日', '2026-12-28'), /「使えない日」が無効になっています/); await assert.rejects(c.fill('使えない色', '#445566'), /「使えない色」が無効になっています/); await c.seeValue({ label: '使えない日' }, '2026-01-01'); await c.seeValue({ label: '使えない色' }, '#112233');
    await c.seeValue({ label: '日付' }, '2026-12-28'); await c.seeValue({ label: '色' }, '#ff8800'); await c.seeValue({ label: '大きさ' }, '7'); await c.seeValue({ label: '固定' }, '2026-01-01'); assert.deepEqual(await c.evaluate('記録を読む', () => window.heard), []); await c.fill({ label: '日付' }, ''); await c.seeValue({ label: '日付' }, ''); await c.fill({ label: '音量の数' }, '30'); await c.seeValue({ label: '音量の数' }, '30');
  });
});
test('伏せる値でないと書いた文字は伏せない。パスワード欄は、書いても伏せる', async (t) => {
  const ui = await hunt(t, {}, async (c) => { await c.fill({ label: '名前' }, 'さくら', { secret: false }); await c.fill({ label: '合言葉' }, 'himitsu', { secret: false }); });
  assert.ok(ui.states.some((x) => x.current?.detail.includes('さくら'))); assert.ok(!JSON.stringify(ui.states).includes('himitsu'));
});
test('記事や補足の欄を役割で、部品の内側を css で指せる', async (t) => {
  await hunt(t, {}, async (c) => {
    await c.see({ role: 'article', text: '牛乳' }); await c.see({ role: 'complementary', text: '補足' }); await c.see({ role: 'region', name: '今日' }); await c.seeCount({ role: 'banner' }, 1);
    await c.tap({ css: '.inner > .deep' }); await c.seeCount({ css: 'button.deep' }, 1); await c.see({ within: { css: 'x-box' }, css: '.deep' });
  });
});
test('速度の設定に関わらず、決めた間隔で打つ', async (t) => {
  await hunt(t, {}, async (c) => {
    await c.fill({ label: '名前' }, 'あいうえ', { interval: 120 }); await c.type('おか', { interval: 120 }); const gaps = await c.evaluate('間隔を読む', () => window.gaps); assert.equal(gaps.length, 5); assert.ok(Math.min(...gaps) >= 100, gaps.join());
    await assert.rejects(c.fill({ label: '名前' }, 'あ', { interval: -1 }), /0 以上/); await assert.rejects(async () => c.type('あ', { interval: NaN }), /0 以上/);
  });
});
test('配色を途中で切り替え、先に動かす処理へ値を渡し、答えに画像などの中身を使える', async (t) => {
  await hunt(t, { browser: { colorScheme: 'light', init: { run: (x) => { window.who = x.name; }, arg: { name: '花子' } }, routes: [{ url: '**/ask', answer: { body: Buffer.from([0, 255, 8]) } }] } }, async (c) => {
    await c.see('受け取った 花子'); await c.see('明るい画面'); await c.setColorScheme('dark'); await c.see('暗い画面'); await c.setColorScheme('light'); await c.see('明るい画面'); await c.tap('尋ねる'); await c.see('届いた 0,255,8');
  });
});
