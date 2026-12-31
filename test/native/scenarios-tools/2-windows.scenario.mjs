import assert from 'node:assert/strict';
import path from 'node:path';
import { category, item } from '@tomk79/anomalyhunt';

const file = path.join(import.meta.dirname, '..', 'electron-tools', 'pre.cjs');
export default category('02', 'ウィンドウと操作', [
  item('02-1', 'ウィンドウを選んで操作し、位置を変える', async (t) => {
    await t.step('付箋を2枚開く', '重ならずに並ぶ', async () => {
      await t.tap('付箋を開く'); await t.see('1 枚目'); await t.window({ title: '道具' }); await t.tap('付箋を開く'); await t.window({ title: '付箋 2' }, '2枚目の付箋'); await t.see('2 枚目');
      // 並べて表示する画面では、少し遅れて動く
      await t.check('どれも重ならない', async () => { const all = await t.evaluateMain('置き場所を調べる', ({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getBounds())); assert.equal(all.length, 3); return all.every((a) => all.every((b) => a === b || a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)); });
    });
    await t.step('1枚目だけに貼る', '2枚目は変わらない', async () => { await t.window({ url: 'n=1' }); await t.tap('貼る'); await t.see('貼りました'); await t.window({ title: '付箋 2' }); await t.see('貼る'); await t.notSee('貼りました'); });
    await t.step('選んだ付箋を閉じる', '手前のウィンドウに戻る', async () => { await t.tap('閉じる'); await t.window(); await t.notSee('2 枚目'); });
    await t.step('本体を狭くして動かし、開き直す', '同じ位置と大きさで開く', async () => { await t.window({ title: '道具' }); await t.setWindow({ x: 90, y: 120, width: 440, height: 360 }); await t.seeWindow({ x: 90, y: 120, width: 440, height: 360 }); await t.restart(); await t.seeWindow({ x: 90, y: 120, width: 440, height: 360 }); });
  }),
  item('02-2', 'ファイルとダイアログ', async (t) => {
    await t.step('ファイルを渡す', '本当の場所が読める', async () => { await t.attach({ label: '選ぶ' }, file); await t.see(`選んだ: ${file}`); await t.dropFiles('ここで右クリック', file); await t.see(`落ちた: ${file}`); });
    await t.step('確認に答える', '答えどおりになる', async () => { await t.answerDialog(false); await t.tap('確認する'); await t.seeDialog('消しますか？'); await t.see('やめました'); await t.answerDialog(true); await t.tap('確認する'); await t.see('消しました'); });
  }),
  item('02-3', 'OS のメニューから選ぶ', { manual: true }, async (t) => {
    await t.step('右クリックして選ぶ', '選んだものが動く', async () => { await t.rightClick('ここで右クリック'); await t.tap('複製'); await t.see('複製した'); });
    await t.step('下の階層から選ぶ', '選んだものが動く', async () => { await t.rightClick('ここで右クリック'); await t.tap('その他'); await t.tap('消す'); await t.see('消した'); });
  }),
  item('02-4', '人の操作を待つ', { manual: true }, async (t) => {
    await t.step('後で変わるように仕掛ける', '変化を待てる', () => t.evaluate('人の代わりに、12 秒後に押す', () => { setTimeout(() => { document.querySelector('#out').textContent = '人が触った'; }, 12_000); }));
    await t.byHand('画面のどこかを触る', '「人が触った」と出る', () => t.see('人が触った'));
  }),
]);
