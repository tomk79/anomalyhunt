import { category, item } from '@tomk79/anomalyhunt';

/** ファイル名の欄。OS ごとに、部品の名前が違う */
const fields = { macos: { testId: 'saveAsNameTextField' }, linux: { label: 'Name' }, windows: { role: 'textbox', name: Intl.DateTimeFormat().resolvedOptions().locale.startsWith('ja') ? 'ファイル名:' : 'File name:' } };
export default category('1', 'OS のダイアログ', [
  item('1-1', '保存先のダイアログで、ファイル名を入れ直せる', async (t) => {
    const field = fields[t.env.os];
    await t.step('「書き出す」を押し、名前を変えて決める', '画面に、入れ直した名前が出る', async () => {
      await t.tap({ role: 'button', name: '書き出す' });
      await t.see({ role: 'button', name: 'この名前にする' });
      await t.fill(field, 'anomalyhunt-new');
      await t.seeValue(field, 'anomalyhunt-new');
      await t.tap({ role: 'button', name: 'この名前にする' });
      await t.see('結果: anomalyhunt-new');
    });
  }),
  item('1-2', '閉じる代わりに隠すウィンドウの後も、見えているウィンドウを動かす', async (t) => {
    for (const k of ['1回目', '2回目']) await t.step(`設定を開いて、隠す（${k}）`, '元のウィンドウに戻る', async () => {
      await t.tap({ role: 'button', name: '設定を開く' }); await t.see({ role: 'heading', name: '設定' });
      await t.tap({ role: 'button', name: '隠す' }); await t.see({ role: 'heading', name: '書き出し' });
    });
  }),
]);
