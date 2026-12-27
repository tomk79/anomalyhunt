import { category, item } from '@tomk79/anomalyhunt';

export default category('2', '部品', [
  item('2-1', '切り替えと選択', async (t) => {
    await t.step('「知らせる」を切り替える', '「知らせます」に変わる', async () => { await t.seeValue({ role: 'switch', name: '知らせる' }, 'false'); await t.tap({ role: 'switch', name: '知らせる' }); await t.see({ text: '知らせます' }); await t.seeValue({ role: 'switch', name: '知らせる' }, 'true'); });
    await t.step('色で「緑」を選ぶ', '「いまの色: 緑」に変わる', async () => { await t.select({ testId: 'color' }, '緑'); await t.see({ text: 'いまの色: 緑' }); });
  }),
  item('2-2', '遠くまでスクロールする', async (t) => {
    await t.step('「行 35」までスクロールする', '「行 35」が見える', async () => { await t.scrollTo({ text: '行 35' }); });
  }),
  item('2-3', 'OS の許可のダイアログに答える', { skipOn: ['mac'] }, async (t) => {
    await t.step('「許可を求める」を押す', 'OS が、通知を許可するかを尋ねる', async () => { await t.scrollTo('許可を求める'); await t.tap('許可を求める'); await t.see({ role: 'dialog' }); });
    await t.step('許可しない', '「許可の状態: 拒否」に変わる', async () => { await t.tap({ role: 'button', within: { role: 'dialog' }, nth: t.env.target === 'ios' ? 0 : 1 }); /* ボタンの文字は端末の言語で変わるので、並び順で指す */ await t.see({ text: '許可の状態: 拒否' }); });
  }),
  item('2-4', 'URL で場所を指定して開く', { start: 'ahfixture://notes', skipOn: ['mac'] }, async (t) => {
    await t.step('開いた直後の画面を見る', '「場所: notes」と表示される', async () => { await t.see({ text: '場所: notes' }); });
    await t.step('別の場所を開く', '「場所: about」に変わる', async () => { await t.open('ahfixture://about'); await t.see({ text: '場所: about' }); });
  }),
]);
