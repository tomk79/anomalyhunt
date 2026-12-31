// 保存先を尋ねるダイアログと、閉じる代わりに隠す設定ウィンドウを開くだけのアプリ。ファイルは書かない
const { app, BrowserWindow, dialog, ipcMain } = require('electron'); const path = require('node:path');
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 560, height: 300, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  ipcMain.handle('export', async () => { const { filePath } = await dialog.showSaveDialog(w, { defaultPath: path.join(app.getPath('userData'), '元の名前.txt'), buttonLabel: 'この名前にする', properties: ['showOverwriteConfirmation'] }); return filePath ? path.basename(filePath) : 'やめた'; });
  let s; ipcMain.handle('settings', () => { if (s) return s.show(); s = new BrowserWindow({ width: 400, height: 240, webPreferences: { nodeIntegration: true, contextIsolation: false } }); s.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<h1>設定</h1><button onclick="require(\'electron\').ipcRenderer.invoke(\'done\')">隠す</button>')}`); });
  ipcMain.handle('done', () => { s.hide(); w.focus(); });
  w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<h1>書き出し</h1><button onclick="require(\'electron\').ipcRenderer.invoke(\'export\').then(n=>{document.querySelector(\'p\').textContent=\'結果: \'+n})">書き出す</button><p></p><button onclick="require(\'electron\').ipcRenderer.invoke(\'settings\')">設定を開く</button>')}`);
});
app.on('window-all-closed', () => app.quit());
