import { category, item } from '@tomk79/anomalyhunt';

const field = { testId: 'saveAsNameTextField' };
export default category('1', 'OS のダイアログ', [
  item('1-1', '保存先のダイアログで、ファイル名を入れ直せる', async (t) => {
    await t.step('「書き出す」を押し、名前を変えて決める', '画面に、入れ直した名前が出る', async () => {
      await t.tap({ role: 'button', name: '書き出す' });
      await t.see({ role: 'button', name: 'この名前にする' });
      await t.fill(field, 'anomalyhunt-new');
      await t.seeValue(field, 'anomalyhunt-new');
      await t.tap({ role: 'button', name: 'この名前にする' });
      await t.see('結果: anomalyhunt-new');
    });
  }),
]);
