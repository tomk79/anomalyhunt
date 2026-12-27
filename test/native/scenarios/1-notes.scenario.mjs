import { category, item } from '@tomk79/anomalyhunt';

const row = (text) => ({ role: 'listitem', text });
export default category('1', 'メモ', [
  item('1-1', '追加したメモが、開き直しても残る', async (t) => {
    await t.step('「牛乳を買う」と入力して「追加」を押す', '「牛乳を買う」が増えて 3 件になり、入力欄が空に戻る', async () => {
      await t.fill({ label: 'メモの内容' }, '牛乳を買う'); await t.seeValue({ label: 'メモの内容' }, '牛乳を買う');
      await t.tap({ role: 'button', name: '追加' });
      await t.see(row('牛乳を買う')); await t.see({ text: '3 件' }); await t.seeValue({ label: 'メモの内容' }, '');
    });
    await t.step('アプリを開き直す', '「牛乳を買う」が残っている', async () => { await t.restart(); await t.see({ role: 'heading', name: 'メモ帳' }); await t.see(row('牛乳を買う')); });
  }),
  item('1-2', '前の項目のデータが残らず、確認してから削除できる', async (t) => {
    await t.step('「電球を買う」の「削除」を押す', '削除するかの確認が開く', async () => { await t.see({ text: '2 件' }); await t.notSee({ text: '牛乳を買う' }); await t.tap({ role: 'button', name: '削除', within: row('電球を買う') }); await t.see({ role: 'button', name: '削除する' }); });
    await t.step('「やめる」を押す', '一覧は変わらない', async () => { await t.tap({ role: 'button', name: 'やめる' }); await t.notSee({ role: 'button', name: '削除する' }); await t.see({ text: '2 件' }); });
    await t.step('もう一度押して「削除する」を押す', '「電球を買う」が消えて 1 件になる', async () => { await t.tap({ role: 'button', name: '削除', within: row('電球を買う') }); await t.tap({ role: 'button', name: '削除する' }); await t.notSee({ text: '電球を買う' }); await t.see({ text: '1 件' }); });
  }),
]);
