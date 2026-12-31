import assert from 'node:assert/strict';
import { category, item } from '@tomk79/anomalyhunt';

export default category('1', 'アプリが答えなくなったとき', [
  item('1-1', '答えない間に送ったキーを、後から効かせない', async (t) => {
    await t.step('アプリを 45 秒止めて、キーを押す', '待つのをやめて、アプリを止める', async () => {
      await t.evaluateMain('しばらく答えなくする', () => { setTimeout(() => { const end = Date.now() + 45_000; while (Date.now() < end); }, 0); }); await assert.rejects(t.key('Escape'), /アプリを止めました/); await assert.rejects(t.key('Escape'), /アプリが終了しました/);
    });
  }),
  item('1-2', '次の項目は、開き直したアプリで進む', async (t) => { await t.step('メニューを選ぶ', '画面に届く', async () => { await t.menu('道具箱', '数える'); await t.see('1 回'); }); }),
  // 本物のマウスが届かない画面（XWayland のない Wayland）では、閉じるまで止まるダイアログを押せない
  ...(process.platform === 'linux' && !process.env.DISPLAY ? [item('1-3', '押せないダイアログで、止まり続けずに、理由を示す', async (t) => {
    await t.step('ダイアログを開いて、押そうとする', '押せない理由が出る', async () => { await t.menu('道具箱', '尋ねる'); await assert.rejects(t.menu('道具箱', '数える'), /アプリが答えない/); await assert.rejects(t.tap({ role: 'button', name: 'はい' }), /ボタンを押せません/); });
  })] : []),
]);
