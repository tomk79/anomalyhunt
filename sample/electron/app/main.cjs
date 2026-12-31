const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const fs = require('node:fs'); const path = require('node:path');

const file = () => path.join(app.getPath('userData'), 'notes.json');
const read = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return ['本を返す', '電球を買う']; } };
let main;
const write = (notes) => { fs.writeFileSync(file(), JSON.stringify(notes)); main.webContents.send('notes', notes); };
const open = (page, size) => { const w = new BrowserWindow({ ...size, webPreferences: { preload: path.join(__dirname, 'preload.cjs') } }); w.loadFile(path.join(__dirname, page)); return w; };

ipcMain.handle('notes', read);
ipcMain.handle('add', (_e, text) => write([text, ...read()]));
ipcMain.handle('settings', () => { open('settings.html', { width: 420, height: 260 }); });
ipcMain.handle('close', (e) => BrowserWindow.fromWebContents(e.sender).close());
ipcMain.handle('remove', async (_e, text) => {
  const { response } = await dialog.showMessageBox(main, { message: `「${text}」を削除しますか`, buttons: ['削除する', 'やめる'], cancelId: 1 });
  if (response === 0) write(read().filter((n) => n !== text));
});
app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []), { role: 'editMenu' }, { label: 'メモ', submenu: [
    { label: '新しいメモ', accelerator: 'CommandOrControl+N', click: () => main.webContents.send('focus') }, { label: 'すべて消す', click: () => write([]) }] }]));
  main = open('index.html', { width: 640, height: 480 });
});
app.on('window-all-closed', () => app.quit());
