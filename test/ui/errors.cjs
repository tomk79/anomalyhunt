// 操作パネルの main プロセスで起きたエラーを、ダイアログにせずファイルへ残す
const { appendFileSync } = require('node:fs');
process.on('uncaughtException', (e) => appendFileSync(process.env.ANOMALYHUNT_TEST_ERRORS, `${e.stack}\n`));
// ページから合図が来たら、人が閉じるボタンを押したときと同じように、ウィンドウを閉じる
const { app } = require('electron');
app.on('web-contents-created', (_e, contents) => contents.on('page-title-updated', (_x, title) => { if (title === 'test:close') require('electron').BrowserWindow.fromWebContents(contents).close(); }));
