import { category, item } from '@tomk79/anomalyhunt';

export default category('3', '外部サービス', [
  item('3-1', '今日のひとことが表示される', async (t) => {
    await t.step('メモの一覧を開いた直後の画面を見る', '画面の上に、今日のひとことが表示される', async () => {
      if (t.env.services.quote === 'local') await t.see({ text: '急がば回れ' });
      await t.notSee({ text: 'ひとことを取得できませんでした' });
    });
  }),
]);
