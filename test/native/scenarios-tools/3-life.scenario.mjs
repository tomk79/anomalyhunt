import { category, item } from '@tomk79/anomalyhunt';

/** アプリを自分で終わらせ、終わったと分かるまで待つ */
const quit = async (t, app) => {
  await app.evaluateMain('アプリを終わらせる', ({ app }) => { setTimeout(() => app.quit(), 50); });
  await t.check('アプリが終わった', () => app.evaluateMain('まだ動いているかを尋ねる', () => 0).then(() => false, (e) => /アプリが終了しました/.test(e.message)));
};
export default category('03', '途中で終わるアプリ', [
  item('03-1', '一緒に動かすアプリが、途中で終わる', { instances: { 相手: {} } }, async (t) => {
    await t.step('相手だけを終わらせる', 'こちらは動き続ける', async () => { await quit(t, t.app('相手')); await t.see('引数なし'); });
  }),
  item('03-2', '次の項目では、両方とも動く', { instances: { 相手: {} } }, async (t) => {
    await t.step('両方を見る', '両方とも動いている', async () => { await t.see('引数なし'); await t.app('相手').see('引数なし'); });
  }),
  item('03-3', '1つだけのアプリが、途中で終わる', async (t) => { await t.step('アプリを終わらせる', '終わる', () => quit(t, t)); }),
  item('03-4', 'その次の項目でも動き、終わったまま片付けられる', async (t) => { await t.step('見てから、終わらせる', '終わる', async () => { await t.see('引数なし'); await quit(t, t); }); }),
]);
