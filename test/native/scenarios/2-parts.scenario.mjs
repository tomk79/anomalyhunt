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
    await t.step('別の場所を開く', '「場所: about」に変わり、入力の途中は残る', async () => {
      // アプリを開き直していれば、入れかけの文字は消える
      const pin = { label: '暗証' }; await t.scrollTo(pin); await t.fill(pin, 'xyz'); await t.see({ text: '暗証は 3 文字' });
      await t.open('ahfixture://about'); await t.scrollTo({ text: '場所: about' }); await t.scrollTo({ text: '暗証は 3 文字' });
    });
  }),
  item('2-5', '入れ直すと、前の値が残らない', async (t) => {
    await t.step('暗証に長い値を入れてから、短い値を入れ直す', '長い値が消えて、3 文字になる', async () => {
      const pin = { label: '暗証' }; await t.scrollTo(pin);
      await t.fill(pin, 'a1'.repeat(35)); await t.see({ text: '暗証は 70 文字' }); await t.fill(pin, 'xyz'); await t.see({ text: '暗証は 3 文字' });
    });
  }),
  item('2-6', 'プレースホルダーと同じ文字を入れてから、入れ直す', async (t) => {
    const memo = { label: 'メモの内容' };
    await t.step('「メモの内容」と入れる', '欄に「メモの内容」と入る', async () => { await t.fill(memo, 'メモの内容'); await t.seeValue(memo, t.env.target === 'ios' ? '' : 'メモの内容'); /* iOS は、空の欄と区別しない */ });
    await t.step('「牛乳」と入れ直す', '「牛乳」だけが入る', async () => { await t.fill(memo, '牛乳'); await t.seeValue(memo, '牛乳'); });
  }),
  item('2-7', '画面に収まらない複数行の欄も、全部を消して入れ直す', async (t) => {
    await t.step('30 行の「長い文」に「短い」と入れる', '元の文が残らず、2 文字になる', async () => {
      const long = { label: '長い文' }; await t.scrollTo(long); await t.fill(long, '短い'); await t.seeValue(long, '短い'); await t.see({ text: '長い文は 2 文字' });
    });
  }),
  item('2-8', '横に並んだ一覧の、隠れているものを押す', async (t) => {
    // 一覧がウィンドウより狭いと、「札 9」はウィンドウの中にあるのに、一覧の端で切り取られている
    for (const k of [9, 18]) await t.step(`一覧を右へ送り、「札 ${k}」を押す`, `「選んだ札: ${k}」に変わる`, async () => { await t.scrollTo({ text: '選んだ札' }); await t.scrollTo({ role: 'button', name: `札 ${k}` }); await t.tap({ role: 'button', name: `札 ${k}` }); await t.see({ text: `選んだ札: ${k}` }); });
  }),
]);
