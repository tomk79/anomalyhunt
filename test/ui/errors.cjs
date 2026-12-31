// 操作パネルの main プロセスで起きたエラーを、ダイアログにせずファイルへ残す
const { appendFileSync } = require('node:fs');
process.on('uncaughtException', (e) => appendFileSync(process.env.ANOMALYHUNT_TEST_ERRORS, `${e.stack}\n`));
// ページから合図が来たら、人が閉じるボタンを押したときと同じように、ウィンドウを閉じる
const { app } = require('electron');
app.on('web-contents-created', (_e, contents) => contents.on('page-title-updated', (_x, title) => { if (title === 'test:close') require('electron').BrowserWindow.fromWebContents(contents).close(); }));
// 一時停止のキーは、テストの間に本物を奪わないように、登録したことにする。'real' なら本物を使い、'taken' なら、ほかのアプリが使っていることにする
const { ANOMALYHUNT_TEST_KEY: how, ANOMALYHUNT_TEST_KEYS: keys } = process.env;
if (how !== 'real') app.whenReady().then(() => {
  const { globalShortcut } = require('electron'); let press = () => {}; const note = (s) => appendFileSync(keys, `${s}\n`);
  globalShortcut.register = (key, f) => { if (how === 'taken') return false; note(`+${key}`); press = f; return true; };
  globalShortcut.unregister = (key) => { note(`-${key}`); press = () => {}; };
  globalShortcut.unregisterAll = () => { note('-*'); press = () => {}; };
  app.on('web-contents-created', (_e, contents) => contents.on('page-title-updated', (_x, title) => { if (title === 'test:key') press(); }));
});
