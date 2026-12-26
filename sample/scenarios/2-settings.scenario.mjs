import { category, item } from '@tomk79/anomalyhunt';

export default category('2', '設定', [
  item('2-1', '選んだ配色が、読み込み直しても残る', async (t) => {
    await t.step('「設定」を押す', '設定ページが開き、「いまの配色: 明るい」と表示される', async () => {
      await t.tap({ role: 'link', name: '設定' });
      await t.see({ text: 'いまの配色: 明るい' });
    });
    await t.step('配色で「暗い」を選ぶ', '画面全体が暗い配色に変わる', async () => {
      await t.select({ label: '配色' }, '暗い');
      await t.see({ text: 'いまの配色: 暗い' });
    });
    await t.step('ページを読み込み直す', '暗い配色のまま表示される', async () => {
      await t.reload();
      await t.see({ text: 'いまの配色: 暗い' });
    });
  }),
  item('2-2', '配色を元に戻せる', { start: '/settings.html' }, async (t) => {
    await t.step('下までスクロールして「配色を元に戻す」を押す', 'ページの先頭へ戻り、「いまの配色: 明るい」と表示される', async () => {
      await t.select({ label: '配色' }, '暗い');
      await t.tap({ role: 'button', name: '配色を元に戻す' });
      await t.see({ text: 'いまの配色: 明るい' });
    });
    await t.step('「メモへ戻る」を押す', 'メモの一覧に戻る', async () => {
      await t.tap({ role: 'link', name: 'メモへ戻る' });
      await t.see({ role: 'heading', name: 'メモ帳' });
    });
  }),
]);
