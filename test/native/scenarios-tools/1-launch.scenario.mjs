import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { category, item } from '@tomk79/anomalyhunt';

let home;
export default category('01', '起動と保存先', [
  item('01-1', '起動の条件と初期データが、項目ごとに渡る', {
    launch: { electronArgs: ['-r', './../../native/electron-tools/pre.cjs'], args: ['--mode=試験'], env: { AH_WHO: '太郎' } },
    prepare: async ({ appDir }) => { home = appDir; await writeFile(path.join(appDir, 'Documents', 'note.txt'), '置いたメモ'); },
  }, async (t) => {
    await t.step('起動した画面を見る', '条件がすべて届いている', () => t.see('先読み済み、太郎、--mode=試験、書類: 置いたメモ、鍵あり'));
    await t.step('書類に書く', '書類フォルダにも、テスト専用の場所に書かれる', async () => { await t.fill({ label: '書類' }, '書き直し'); await t.tap('書く'); await t.see('書類: 書き直し'); await t.check('ファイルに入る', async () => await readFile(path.join(home, 'Documents', 'note.txt'), 'utf8') === '書き直し'); });
    await t.step('アプリを開き直す', '条件も中身もそのまま', async () => { await t.restart(); await t.see('先読み済み、太郎、--mode=試験、書類: 書き直し'); });
  }),
  item('01-2', '前の項目の条件とデータが残らない', async (t) => {
    await t.step('起動した画面を見る', '条件も中身も、実行先の設定どおり', () => t.see('先読みなし、名なし、引数なし、書類: 空'));
    await t.step('メインプロセスで場所を調べる', 'すべてテスト専用のホームの中にある', async () => { const got = await t.evaluateMain('保存先を調べる', ({ app }, names) => names.map((n) => app.getPath(n)), ['userData', 'documents']); assert.ok(got.every((p) => p.includes('.anomalyhunt'))); assert.equal(await t.evaluate('題名を読む', (x) => document.title + x, '!'), '道具!'); });
  }),
  item('01-4', '開き直しても、決めたダイアログの答えと記録が残る', async (t) => {
    await t.step('答えを決めてから開き直す', '開き直した後のダイアログに、その答えが使われる', async () => { await t.answerDialog(true); await t.answerDialog(false); await t.tap('確認する'); await t.see('消しました'); await t.restart(); await t.tap('確認する'); await t.see('やめました'); await t.seeDialog('消しますか？'); await t.seeDialog('消しますか？'); });
  }),
  item('01-5', '通信の差し替えは、開き直しても続く', async (t) => {
    const read = () => t.check('差し替えた答えが届く', async () => await t.evaluate('読む', () => fetch('https://api.example.invalid/n').then((r) => r.text())) === '7');
    await t.step('通信の答えを決める', '本物の代わりに、決めた答えが届く', async () => { await t.route('https://api.example.invalid/*', { body: '7' }); await read(); await t.restart(); await read(); });
  }),
  item('01-3', 'アプリを2つ同時に動かす', { launch: { env: { AH_WHO: '一郎' } }, instances: { 相手: { launch: { env: { AH_WHO: '花子' } } } }, prepare: async ({ appDir, instances }) => { assert.notEqual(appDir, instances.相手.appDir); await mkdir(path.join(instances.相手.appDir, 'Documents'), { recursive: true }); await writeFile(path.join(instances.相手.appDir, 'Documents', 'note.txt'), '相手のメモ'); } }, async (t) => {
    const other = t.app('相手');
    await t.step('両方の画面を見る', 'それぞれの条件とデータで動いている', async () => { await t.see('一郎、引数なし、書類: 空'); await other.see('花子、引数なし、書類: 相手のメモ'); });
    await t.step('交互に書く', '互いに混ざらない', async () => { await t.fill({ label: '書類' }, 'あ'); await other.fill({ label: '書類' }, 'い'); await t.tap('書く'); await other.tap('書く'); await t.see('書類: あ'); await other.see('書類: い'); const a = await t.evaluateMain('置き場所', ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds()), b = await other.evaluateMain('置き場所', ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds()); assert.ok(a.x + a.width <= b.x, JSON.stringify([a, b])); });
  }),
]);
