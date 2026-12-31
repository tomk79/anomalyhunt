import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { category, item } from '@tomk79/anomalyhunt';

const files = path.join(import.meta.dirname, '..', '..', '.tmp', 'files'), photo = path.join(files, 'anomalyhunt.png'), text = path.join(files, 'anomalyhunt-しるし.txt');
export default category('3', '端末', [
  item('3-1', 'ホーム画面と、ほかのアプリを行き来する', { skipOn: ['mac', 'linux', 'windows'] }, async (t) => {
    const ios = t.env.target === 'ios', memo = { label: 'メモの内容' };
    await t.step('文字を入れかけて、ホーム画面へ戻る', 'ホーム画面が出る', async () => { await t.fill(memo, '入れかけ'); await t.device.home(); await t.device.app('home').see(ios ? 'Fixture' : { text: 'Chrome' }); });
    await t.step('設定のアプリを開く', '設定の画面が出る', async () => { const id = ios ? 'com.apple.Preferences' : 'com.android.settings'; await t.device.open(id); await t.device.app(id, '設定').see(ios ? { role: 'searchbox' } : { role: 'list' }); });
    await t.step('ホーム画面から、テスト対象のアプリに戻る', '入れかけの文字が残っている', async () => { await t.device.home(); if (ios) await t.device.app('home').tap('Fixture'); else await t.device.open(); await t.seeValue(memo, '入れかけ'); });
  }),
  item('3-2', '端末にファイルを入れ、アプリが保存したファイルを読む', { skipOn: ['mac', 'linux', 'windows'], prepare: async () => { await mkdir(files, { recursive: true }); await writeFile(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')); await writeFile(text, 'しるし'); } }, async (t) => {
    const ios = t.env.target === 'ios', saved = ios ? 'Documents/notes.txt' : 'shared_prefs/app.xml';
    await t.step('メモを追加する', '保存されたファイルに入る', async () => { await t.fill({ label: 'メモの内容' }, '牛乳'); await t.tap('追加'); await t.check('ファイルに入る', async () => (await t.device.readFile(saved)).toString().includes('牛乳')); });
    await t.step('画像とファイルを端末に入れる', 'ファイルのアプリに出る', async () => {
      await t.device.addFile(photo); await t.device.addFile(text); if (ios) return; // iOS の「ファイル」は、開く場所が前回の続きになる
      await t.device.open('com.google.android.documentsui'); await t.device.app('com.google.android.documentsui', 'ファイル').see({ text: 'anomalyhunt-しるし.txt' });
    });
    // 長押しで選ぶ一覧は、指で触ったときだけ反応する
    if (!ios) await t.step('ファイルのアプリで、入れたファイルを長押しする', '1件が選ばれる', async () => { const app = t.device.app('com.google.android.documentsui', 'ファイル'); await app.longPress({ text: 'anomalyhunt-しるし.txt' }); await app.see({ text: '1 selected' }); });
  }),
  item('3-4', 'アイコンの長押しからウィジェットを置いて押す', { skipOn: ['mac', 'linux', 'windows', 'android', 'release'] }, async (t) => {
    const home = t.device.app('home'), icon = { role: 'img', name: 'Fixture', exact: true };
    await t.step('ホーム画面で、アプリのアイコンを長押しする', 'ウィジェットの大きさを選ぶボタンが出る', async () => { await t.device.home(); await home.longPress(icon, 1.2); await home.see({ role: 'button', name: '小型のウィジェット' }); });
    await t.step('小型のウィジェットを選ぶ', 'アイコンがウィジェットに変わる', async () => { await home.tap({ role: 'button', name: '小型のウィジェット' }); await home.see({ text: 'メモの入口' }); });
    await t.step('ウィジェットを押す', 'アプリが開き、「場所: widget」と出る', async () => { await home.tap({ text: 'メモの入口' }); await t.see({ text: '場所: widget' }); });
  }),
  // iOS のウィジェットの一覧では、検索で出た行を名前で指せない（docs/QUESTIONS.md）。上の 3-4 の方法で置く
  item('3-3', 'ホーム画面にウィジェットを置いて押す', { skipOn: ['mac', 'linux', 'windows', 'ios'] }, async (t) => {
    const home = t.device.app('home');
    await t.step('ホーム画面の空いた所を長押しし、ウィジェットの一覧で「Fixture」を探す', 'アプリのウィジェットが出る', async () => { await t.device.home(); await home.longPress({ text: 'Home', exact: true }, 1.2); await home.tap({ text: 'Widgets', exact: true }); await home.fill({ role: 'textbox' }, 'Fixture'); await home.tap({ text: 'Fixture', exact: true }); await home.see({ role: 'button', name: '押した数' }); });
    await t.step('ウィジェットを置いて、ホーム画面に戻る', 'ホーム画面にある', async () => { await home.tap({ role: 'button', name: '押した数' }); await home.tap({ role: 'button', name: 'Add' }); await t.device.home(); await home.see({ text: '押した数: 0' }); });
    await t.step('ウィジェットを2回押す', '数が増える', async () => { await home.tap({ text: '押した数: 0' }); await home.see({ text: '押した数: 1' }); await home.tap({ text: '押した数: 1' }); await home.see({ text: '押した数: 2' }); });
  }),
]);
