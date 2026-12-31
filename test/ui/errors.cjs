// 操作パネルの main プロセスで起きたエラーを、ダイアログにせずファイルへ残す
const { appendFileSync } = require('node:fs');
process.on('uncaughtException', (e) => appendFileSync(process.env.ANOMALYHUNT_TEST_ERRORS, `${e.stack}\n`));
