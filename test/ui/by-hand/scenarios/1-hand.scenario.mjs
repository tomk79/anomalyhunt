import { category, item } from '@tomk79/anomalyhunt';

export default category('1', '操作待ち', [
  item('1-1', '最初の画面', async (t) => { await t.step('開いた画面を見る', '「まだ」と出ている', () => t.see('まだ')); }),
  item('1-2', '人が触る', { manual: true }, async (t) => { await t.byHand('画面を指で触る', '「触った」に変わる', () => t.see('触った')); }),
]);
