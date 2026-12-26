import { category, item } from '@tomk79/anomalyhunt';

export default category('1', 'メモの基本操作', [
  item('1-1', 'メモを追加できる', async (t) => {
    await t.step('「牛乳を買う」と入力する', '入力欄に「牛乳を買う」と表示される', async () => {
      await t.fill({ label: 'メモの内容' }, '牛乳を買う');
      await t.seeValue({ label: 'メモの内容' }, '牛乳を買う');
    });
    await t.step('「追加」を押す', '一覧の先頭に「牛乳を買う」が増え、入力欄が空に戻る', async () => {
      await t.tap({ role: 'button', name: '追加' });
      await t.see({ role: 'listitem', nth: 0, text: '牛乳を買う' });
      await t.seeCount({ role: 'listitem' }, 3);
      await t.seeValue({ label: 'メモの内容' }, '');
    });
  }),
  item('1-2', 'メモを済みにできる', async (t) => {
    await t.step('「本を返す」にチェックを付ける', 'チェックが付いて文字が薄くなり、残りが 1 件になる', async () => {
      await t.see({ text: '残り 2 件' });
      await t.tap({ role: 'checkbox', name: '本を返す' });
      await t.seeValue({ role: 'checkbox', name: '本を返す' }, 'true');
      await t.see({ text: '残り 1 件' });
    });
  }),
  item('1-3', 'メニューからメモを削除できる', async (t) => {
    await t.step('「電球を買う」のメニューを開く', '「削除」のあるメニューが開く', async () => {
      await t.tap({ role: 'button', name: '「電球を買う」のメニュー' });
      await t.see({ role: 'menuitem', name: '削除' });
    });
    await t.step('「削除」を押す', '削除してよいかの確認が出る。一覧はまだ変わらない', async () => {
      await t.tap({ role: 'menuitem', name: '削除' });
      await t.see({ role: 'dialog', name: '削除の確認' });
      await t.seeCount({ role: 'listitem' }, 2);
    });
    await t.step('「削除する」を押す', '確認が閉じ、「電球を買う」が一覧から消える', async () => {
      await t.tap({ role: 'button', name: '削除する' });
      await t.notSee({ role: 'dialog' });
      await t.notSee({ text: '電球を買う' });
      await t.see({ text: '本を返す' });
    });
  }),
]);
