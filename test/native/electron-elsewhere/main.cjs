// 渡された保存先を使わず、自分で決めた場所に変えるアプリ
const { app, BrowserWindow } = require('electron');
app.setPath('userData', process.env.AH_ELSEWHERE);
app.whenReady().then(() => new BrowserWindow({ width: 400, height: 300 }).loadURL('data:text/html,<h1>elsewhere</h1>'));
