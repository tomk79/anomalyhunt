// 保存先を自分で決め、書類フォルダにも書き、前の位置に戻り、複数のウィンドウと OS のメニューを開くアプリ
const { app, BrowserWindow, Menu, ipcMain, safeStorage } = require('electron'); const fs = require('node:fs'); const path = require('node:path');
app.setPath('userData', path.join(app.getPath('appData'), 'どうぐ')); fs.mkdirSync(app.getPath('userData'), { recursive: true });
const note = path.join(app.getPath('documents'), 'note.txt'), place = path.join(app.getPath('userData'), 'bounds.json');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }; const web = { preload: path.join(__dirname, 'preload.cjs') };
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 520, height: 420, title: '道具', ...JSON.parse(read(place) || '{}'), webPreferences: web });
  for (const e of ['moved', 'resized', 'move', 'resize']) w.on(e, () => fs.writeFileSync(place, JSON.stringify(w.getBounds())));
  ipcMain.handle('info', () => [globalThis.PRELOADED ?? '先読みなし', process.env.AH_WHO ?? '名なし', process.argv.filter((a) => a.startsWith('--mode=')).join() || '引数なし', `書類: ${read(note) || '空'}`, safeStorage.encryptString('x').length > 0 ? '鍵あり' : ''].join('、'));
  ipcMain.handle('save', (_e, text) => fs.writeFileSync(note, text)); let n = 0;
  ipcMain.handle('more', () => new BrowserWindow({ width: 300, height: 240, x: w.getBounds().x, y: w.getBounds().y, webPreferences: web }).loadFile('sub.html', { query: { n: String(++n) } }));
  ipcMain.handle('menu', (e) => new Promise((r) => Menu.buildFromTemplate([{ label: '複製', click: () => r('複製した') }, { label: 'その他', submenu: [{ label: '消す', click: () => r('消した') }] }]).popup({ window: BrowserWindow.fromWebContents(e.sender) })));
  w.loadFile('index.html');
});
app.on('window-all-closed', () => app.quit());
