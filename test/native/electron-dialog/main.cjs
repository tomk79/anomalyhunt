// 保存先を尋ねるダイアログを開くだけのアプリ。ファイルは書かない
const { app, BrowserWindow, dialog, ipcMain } = require('electron'); const path = require('node:path');
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 560, height: 300, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  ipcMain.handle('export', async () => { const { filePath } = await dialog.showSaveDialog(w, { defaultPath: '元の名前.txt', buttonLabel: 'この名前にする' }); return filePath ? path.basename(filePath) : 'やめた'; });
  w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<h1>書き出し</h1><button onclick="require(\'electron\').ipcRenderer.invoke(\'export\').then(n=>{document.querySelector(\'p\').textContent=\'結果: \'+n})">書き出す</button><p></p>')}`);
});
app.on('window-all-closed', () => app.quit());
