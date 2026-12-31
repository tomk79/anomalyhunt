import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  // 保存先のダイアログの上に、上書きの確認が重なる。ボタンの名前は、OS ごとに違う
  item('1-3', '重なったダイアログの、手前のものを押せる', { skipOn: ['macos'], prepare: async ({ appDir }) => { await mkdir(appDir, { recursive: true }); await writeFile(path.join(appDir, 'anomalyhunt-old'), ''); } }, async (t) => {
    const yes = t.env.os !== 'windows' ? 'Replace' : Intl.DateTimeFormat().resolvedOptions().locale.startsWith('ja') ? 'はい' : 'Yes';
    await t.step('ある名前で決めて、上書きを選ぶ', '画面に、選んだ名前が出る', async () => {
      await t.tap({ role: 'button', name: '書き出す' }); await t.see({ role: 'button', name: 'この名前にする' });
      await t.fill(fields[t.env.os], 'anomalyhunt-old');
      // ある名前では、入力の候補が開き、本物のマウスで押しても、候補が閉じるだけのことがある。XWayland のない画面では、キーはダイアログに届かないが、ボタンは直に押せる
      if (t.env.os === 'linux' && !process.env.DISPLAY) await t.tap({ role: 'button', name: 'この名前にする' }); else await t.key('Enter');
      await t.tap({ role: 'button', name: yes }); await t.see('結果: anomalyhunt-old');
    });
  }),
  item('1-2', '閉じる代わりに隠すウィンドウの後も、見えているウィンドウを動かす', async (t) => {
    for (const k of ['1回目', '2回目']) await t.step(`設定を開いて、隠す（${k}）`, '元のウィンドウに戻る', async () => {
      await t.tap({ role: 'button', name: '設定を開く' }); await t.see({ role: 'heading', name: '設定' });
      await t.tap({ role: 'button', name: '隠す' }); await t.see({ role: 'heading', name: '書き出し' });
    });
  }),
]);
