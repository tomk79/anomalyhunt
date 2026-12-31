import { category, item } from '@tomk79/anomalyhunt';

export default category('1', 'メモの基本操作', [
  item('1-1', '追加したメモが、開き直しても残る', async (t) => {
    await t.step('「牛乳を買う」と入力して「追加」を押す', '一覧の先頭に「牛乳を買う」が増え、入力欄が空に戻る', async () => {
      await t.fill({ label: 'メモの内容' }, '牛乳を買う');
      await t.tap({ role: 'button', name: '追加' });
      await t.see({ role: 'listitem', nth: 0, text: '牛乳を買う' });
      await t.seeValue({ label: 'メモの内容' }, '');
    });
    await t.step('アプリを開き直す', '「牛乳を買う」が一覧に残っている', async () => {
      await t.restart();
      await t.see({ role: 'listitem', nth: 0, text: '牛乳を買う' });
      await t.seeCount({ role: 'listitem' }, 3);
    });
  }),
  item('1-2', '確認してからメモを削除できる', async (t) => {
    await t.step('「電球を買う」の「削除」を押す', '「電球を買う」を削除するかの確認が、手前に開く', async () => {
      await t.tap({ role: 'button', name: '削除', within: { role: 'listitem', text: '電球を買う' } });
      await t.see({ role: 'button', name: '削除する' });
    });
    await t.step('「やめる」を押す', '確認が閉じ、一覧は変わらない', async () => {
      await t.tap({ role: 'button', name: 'やめる' });
      await t.notSee({ role: 'button', name: '削除する' });
      await t.seeCount({ role: 'listitem' }, 2);
    });
    await t.step('もう一度「削除」を押し、「削除する」を押す', '「電球を買う」が一覧から消える', async () => {
      await t.tap({ role: 'button', name: '削除', within: { role: 'listitem', text: '電球を買う' } });
      await t.tap({ role: 'button', name: '削除する' });
      await t.notSee({ role: 'listitem', text: '電球を買う' });
      await t.seeCount({ role: 'listitem' }, 1);
    });
  }),
  item('1-3', 'メニューとショートカットを使える', async (t) => {
    await t.step('「新しいメモ」のショートカット（Command か Ctrl と N）を押す', '一覧の下に「新しいメモを書けます」と表示され、入力欄にカーソルが移る', async () => {
      await t.key('ControlOrMeta+N');
      await t.see({ text: '新しいメモを書けます' });
    });
    await t.step('メニューの「メモ」から「すべて消す」を選ぶ', '一覧が空になり、「0 件」と表示される', async () => {
      await t.menu('メモ', 'すべて消す');
      await t.see({ text: '0 件' });
      await t.seeCount({ role: 'listitem' }, 0);
    });
  }),
  item('1-4', '設定ウィンドウを開いて閉じられる', async (t) => {
    await t.step('「設定」を押す', '別のウィンドウで「設定」が開く', async () => {
      await t.tap({ role: 'button', name: '設定' });
      await t.see({ role: 'heading', name: '設定' });
    });
    await t.step('「閉じる」を押す', '設定のウィンドウが閉じ、メモの一覧に戻る', async () => {
      await t.tap({ role: 'button', name: '閉じる' });
      await t.see({ role: 'heading', name: 'メモ帳' });
    });
  }),
]);
