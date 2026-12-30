// 保存先を自分で決め、書類フォルダにも書き、前の位置に戻り、複数のウィンドウと OS のメニューを開くアプリ
const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, screen } = require('electron'); const fs = require('node:fs'); const path = require('node:path');
app.setPath('userData', path.join(app.getPath('appData'), 'どうぐ')); fs.mkdirSync(app.getPath('userData'), { recursive: true });
const note = path.join(app.getPath('documents'), 'note.txt'), place = path.join(app.getPath('userData'), 'bounds.json');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }; const web = { preload: path.join(__dirname, 'preload.cjs') };
app.whenReady().then(async () => {
  let quits = true; app.on('window-all-closed', () => { if (quits) app.quit(); });
  // 起動の画面を閉じてから、少し遅れて、画面の右へはみ出したいつもの画面を出す
  let at = {}; if (process.env.AH_SPLASH) {
    quits = false; const s = new BrowserWindow({ width: 300, height: 200, title: '起動中' }); s.loadURL('data:text/html;charset=utf-8,<h1>起動中</h1>'); await new Promise((r) => setTimeout(r, 4000)); s.destroy(); await new Promise((r) => setTimeout(r, 900));
    quits = true; const { workArea: a } = screen.getPrimaryDisplay(); at = { x: a.x + a.width - 300, y: a.y + 40 };
  }
  const w = new BrowserWindow({ width: 520, height: 420, title: '道具', ...at, ...JSON.parse(read(place) || '{}'), webPreferences: web });
  for (const e of ['moved', 'resized', 'move', 'resize']) w.on(e, () => fs.writeFileSync(place, JSON.stringify(w.getBounds())));
  ipcMain.handle('info', () => [globalThis.PRELOADED ?? '先読みなし', process.env.AH_WHO ?? '名なし', process.argv.filter((a) => a.startsWith('--mode=')).join() || '引数なし', `書類: ${read(note) || '空'}`, safeStorage.encryptString('x').length > 0 ? '鍵あり' : ''].join('、'));
  ipcMain.handle('save', (_e, text) => fs.writeFileSync(note, text)); let n = 0;
  ipcMain.handle('more', () => new BrowserWindow({ width: 300, height: 240, x: w.getBounds().x, y: w.getBounds().y, webPreferences: web }).loadFile('sub.html', { query: { n: String(++n) } }));
  ipcMain.handle('menu', (e) => new Promise((r) => Menu.buildFromTemplate([{ label: '複製', click: () => r('複製した') }, { label: 'その他', submenu: [{ label: '消す', click: () => r('消した') }] }]).popup({ window: BrowserWindow.fromWebContents(e.sender) })));
  let count = 0; const tell = (x) => w.webContents.executeJavaScript(`say(${JSON.stringify(x)})`);
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { label: '道具箱', submenu: [{ label: '数える…', click: () => tell(`${++count} 回`) }, { label: '尋ねる', click: () => { dialog.showMessageBoxSync(w, { message: '続けますか', buttons: ['はい'] }); tell('答えた'); } }, { label: '重い仕事', click: () => { tell('始めた'); for (const end = Date.now() + 4500; Date.now() < end;); tell('終えた'); } }, { label: '棚', submenu: [{ label: '終わる', click: () => app.quit() }] }] }]));
  w.loadFile('index.html');
});
