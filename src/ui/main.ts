import { app, BrowserWindow, globalShortcut, ipcMain, powerSaveBlocker, screen, type Rectangle } from 'electron';
import { fileURLToPath } from 'node:url';
import type { PanelState } from '../session.js';

/** 一時停止と再生のキー。どのアプリが手前にあっても効く。選んだ理由は docs/DESIGN.md の 4 章 */
const PLAY_KEY = 'Alt+Space';
const PANEL_WIDTH = 380, DRAFT_WIDTH = 680, FRAME_PAD = 8;
const asset = (name: string) => fileURLToPath(new URL(`../../ui/${name}`, import.meta.url));
const toRunner = (m: object) => { if (process.connected) process.send!(m); };

app.setActivationPolicy('accessory');
process.on('disconnect', () => app.quit());

// ES モジュールの評価が終わるまで ready にならないので、トップレベルでは待たない
void app.whenReady().then(start);

async function start() {
  const { workArea } = screen.getPrimaryDisplay();
  const home: Rectangle = { x: workArea.x + workArea.width - PANEL_WIDTH, y: workArea.y, width: PANEL_WIDTH, height: workArea.height };
  const web = { preload: asset('preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false };

  // type: 'panel' は、押しても製品のアプリを背面に回さない
  const panel = new BrowserWindow({ ...home, type: 'panel', title: 'anomalyhunt', minWidth: 320, minHeight: 600, fullscreenable: false, minimizable: false, acceptFirstMouse: true, backgroundColor: '#f7f7f4', show: false, webPreferences: web });
  const frame = new BrowserWindow({ x: 0, y: 0, width: 10, height: 10, type: 'panel', transparent: true, frame: false, hasShadow: false, resizable: false, focusable: false, roundedCorners: false, enableLargerThanScreen: true, show: false, webPreferences: { ...web, preload: undefined } });
  for (const w of [panel, frame]) {
    w.setAlwaysOnTop(true, 'screen-saver', w === panel ? 1 : 0);
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
  }
  frame.setIgnoreMouseEvents(true);

  let latest: PanelState | undefined, wide = false, awake: number | undefined;
  /** キーを使えるか。登録していない間は undefined、登録できなければ false */
  let key: boolean | undefined;
  /** 登録している間は、ほかのアプリでそのキーを使えない。押して意味のある間だけにする */
  const holdKey = (s: PanelState) => {
    const wanted = (s.phase === 'running' || s.phase === 'preparing') && !(s.record || s.records || s.removing || s.draft || s.asking);
    if (wanted && key === undefined) key = globalShortcut.register(PLAY_KEY, () => panel.webContents.send('playKey'));
    else if (!wanted && key !== undefined) { if (key) globalShortcut.unregister(PLAY_KEY); key = undefined; }
  };
  process.on('message', (m: any) => {
    if (panel.isDestroyed()) return; // 実行中に閉じると、片付けが済むまで、状態や枠が届き続ける
    if (m.type === 'close') { panel.close(); return; }
    if (m.type === 'state') {
      latest = m.state as PanelState; holdKey(latest);
      panel.webContents.send('state', latest, key);
      // 眺めている間は手が動かないので、画面が消えないようにする
      const watching = latest.mode !== 'pause' && (latest.phase === 'running' || latest.phase === 'preparing');
      if (watching && awake === undefined) awake = powerSaveBlocker.start('prevent-display-sleep');
      else if (!watching && awake !== undefined) { powerSaveBlocker.stop(awake); awake = undefined; }
      if (!!latest.draft !== wide) {
        // 送る内容を読みやすくするため、確認画面の間だけ広げる
        wide = !wide; const b = panel.getBounds(); const width = wide ? DRAFT_WIDTH : PANEL_WIDTH;
        panel.setBounds({ x: b.x + b.width - width, y: b.y, width, height: b.height });
      }
    } else if (m.type === 'frame') {
      if (!m.rect) { frame.hide(); return; }
      const { x, y, width, height } = m.rect as Rectangle;
      frame.setBounds({ x: Math.round(x) - FRAME_PAD, y: Math.round(y) - FRAME_PAD, width: Math.round(width) + FRAME_PAD * 2, height: Math.round(height) + FRAME_PAD * 2 });
      if (!frame.isVisible()) frame.showInactive();
    }
  });
  ipcMain.on('command', (_e, command) => toRunner({ type: 'command', command }));
  ipcMain.on('loaded', () => { if (latest) panel.webContents.send('state', latest, key); });
  panel.on('closed', () => { globalShortcut.unregisterAll(); toRunner({ type: 'command', command: { type: 'quit' } }); frame.destroy(); });
  app.on('window-all-closed', () => app.quit());

  await Promise.all([panel.loadFile(asset('panel.html')), frame.loadFile(asset('frame.html'))]);
  panel.showInactive();
  toRunner({ type: 'ready', area: { x: workArea.x, y: workArea.y, width: workArea.width - PANEL_WIDTH, height: workArea.height } });
}
