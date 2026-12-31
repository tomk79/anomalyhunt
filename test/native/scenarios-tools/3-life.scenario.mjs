import assert from 'node:assert/strict';
import { category, item } from '@tomk79/anomalyhunt';

/** 終わったと分かるまで待つ */
const gone = async (t, app) => {
  await t.check('アプリが終わった', () => app.evaluateMain('まだ動いているかを尋ねる', () => 0).then(() => false, (e) => /アプリが終了しました/.test(e.message)));
};
/** アプリを自分で終わらせる */
const quit = async (t, app) => { await app.evaluateMain('アプリを終わらせる', ({ app }) => { setTimeout(() => app.quit(), 50); }); await gone(t, app); };
/** 本物のマウスが届かない画面（XWayland のない Wayland） */
const adrift = process.platform === 'linux' && !process.env.DISPLAY;
export default category('03', '始まりと終わり', [
  item('03-1', '一緒に動かすアプリが、途中で終わる', { instances: { 相手: {} } }, async (t) => {
    await t.step('相手だけを終わらせる', 'こちらは動き続ける', async () => { await quit(t, t.app('相手')); await t.see('引数なし'); });
  }),
  item('03-2', '次の項目では、両方とも動く', { instances: { 相手: {} } }, async (t) => {
    await t.step('両方を見る', '両方とも動いている', async () => { await t.see('引数なし'); await t.app('相手').see('引数なし'); });
  }),
  item('03-3', '1つだけのアプリが、途中で終わる', async (t) => { await t.step('アプリを終わらせる', '終わる', () => quit(t, t)); }),
  item('03-4', 'その次の項目でも動き、終わったまま片付けられる', async (t) => { await t.step('見てから、終わらせる', '終わる', async () => { await t.see('引数なし'); await quit(t, t); }); }),
  item('03-5', 'アプリのメニューから続けて選んでも、選んだ数だけ動く', async (t) => {
    await t.step('メニューから3回数える', '「3 回」と出る', async () => { for (const n of [1, 2, 3]) { await t.menu('道具箱', '数える'); await t.check('数えた', () => t.evaluate('すぐに読む', (x) => document.querySelector('#out').textContent === x, `${n} 回`)); } });
    await t.step('アプリがしばらく答えなくなる仕事を、メニューから始める', '終わるのを待って、先へ進む', async () => { await t.menu('道具箱', '重い仕事'); await t.see('終えた'); });
    if (!adrift) await t.step('閉じるまで止まるダイアログを、メニューから開く', '答えると、先へ進む', async () => { await t.menu('道具箱', '尋ねる'); await assert.rejects(t.menu('道具箱', '数える'), /アプリが答えない/); await t.tap({ role: 'button', name: 'はい' }); await t.see('答えた'); });
    await t.step('入れ子のメニューから終わらせる', 'アプリが終わる', async () => { await t.menu('道具箱', '棚', '終わる'); await gone(t, t); });
  }),
  item('03-7', '修飾キーとファンクションキーを組み合わせる', async (t) => {
    await t.step('Shift+F6 を押す', '画面に届く', async () => { await t.evaluate('押されたキーを出す', () => { addEventListener('keydown', (e) => { if (e.key !== 'Shift') document.querySelector('#out').textContent = `${e.shiftKey} ${e.key}`; }); }); await t.key('Shift+F6'); await t.see('true F6'); });
  }),
  item('03-6', '起動の画面から、いつもの画面へ替わるのを待つ', { launch: { env: { AH_SPLASH: '1' } } }, async (t) => {
    await t.step('起動の画面を見る', 'いつもの画面に替わり、画面の中に収まる', async () => {
      await t.see('起動中'); await t.see('引数なし'); const [b, a] = await t.evaluateMain('置き場所を調べる', ({ BrowserWindow, screen }) => [BrowserWindow.getAllWindows()[0].getBounds(), screen.getPrimaryDisplay().workArea]); assert.ok(b.x + b.width <= a.x + a.width + 1, JSON.stringify([b, a]));
    });
  }),
]);
