import { execFile } from 'node:child_process';
import { app, BrowserWindow, globalShortcut, ipcMain, powerSaveBlocker, screen, type Rectangle } from 'electron';
import { fileURLToPath } from 'node:url';
import type { PanelState } from '../session.js';

const MAC = process.platform === 'darwin', LINUX = process.platform === 'linux';
/** 一時停止と再生のキー。どのアプリが手前にあっても効く。選んだ理由は docs/DESIGN.md の 4 章。Windows と Linux の Alt+Space は、ウィンドウのメニューを開くキー */
const PLAY_KEY = MAC ? 'Alt+Space' : 'Control+Alt+Space';
const PANEL_WIDTH = 380, DRAFT_WIDTH = 680, FRAME_PAD = 8;
const asset = (name: string) => fileURLToPath(new URL(`../../ui/${name}`, import.meta.url));
const toRunner = (m: object) => { if (process.connected) process.send!(m); };

if (MAC) app.setActivationPolicy('accessory');
process.on('disconnect', () => app.quit());

/** ウィンドウを並べて表示する画面（sway・i3）では、浮かせてから、管理役に頼まないと、決めた位置に出ない */
const TILER = !LINUX ? '' : process.env.SWAYSOCK ? 'swaymsg' : process.env.I3SOCK ? 'i3-msg' : '';
function pin(w: BrowserWindow, { x, y, width, height }: Rectangle, again = false) {
  if (!TILER || w.isDestroyed()) return;
  // 並べた大きさに変わる途中だと、浮かせた後に、その大きさへ戻ることがある。落ち着いてから、もう一度頼む
  if (again) for (const ms of [300, 1200]) setTimeout(() => pin(w, { x, y, width, height }), ms);
  execFile(TILER, [`[id=${w.getNativeWindowHandle().readUInt32LE()}] floating enable, border none, resize set ${width} px ${height} px, move absolute position ${x} px ${y} px`], () => {});
}

// ES モジュールの評価が終わるまで ready にならないので、トップレベルでは待たない
void app.whenReady().then(start);

async function start() {
  const { workArea, scaleFactor } = screen.getPrimaryDisplay();
  const home: Rectangle = { x: workArea.x + workArea.width - PANEL_WIDTH, y: workArea.y, width: PANEL_WIDTH, height: workArea.height };
  const web = { preload: asset('preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false };

  // type: 'panel' は、押しても製品のアプリを背面に回さない。macOS にしかない
  const kind = MAC ? { type: 'panel' } : {};
  const panel = new BrowserWindow({ ...home, ...kind, autoHideMenuBar: true, title: 'anomalyhunt', minWidth: 320, minHeight: 600, fullscreenable: false, minimizable: false, acceptFirstMouse: true, backgroundColor: '#f7f7f4', show: false, webPreferences: web });
  const frame = new BrowserWindow({ x: 0, y: 0, width: 10, height: 10, ...kind, ...(LINUX ? { type: 'notification' } : {}), skipTaskbar: true, title: 'anomalyhunt-frame', transparent: true, frame: false, hasShadow: false, resizable: false, focusable: false, roundedCorners: false, enableLargerThanScreen: true, show: false, webPreferences: { ...web, preload: undefined } });
  for (const w of [panel, frame]) {
    w.setAlwaysOnTop(true, 'screen-saver', w === panel ? 1 : 0);
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
  }
  frame.setIgnoreMouseEvents(true); frame.on('page-title-updated', (e) => e.preventDefault()); // 操作役が、この題名で枠を見分ける
  panel.removeMenu();
  /** 画面の拡大を含む、本当の画素の位置で届いた枠を、Electron の座標に直す */
  const place = ({ pixels, ...r }: Rectangle & { pixels?: boolean }): Rectangle => { if (!pixels || MAC) return r; if (!LINUX) return screen.screenToDipRect(null, { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }); return { x: r.x / scaleFactor, y: r.y / scaleFactor, width: r.width / scaleFactor, height: r.height / scaleFactor }; };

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
        const to = { x: b.x + b.width - width, y: b.y, width, height: b.height }; panel.setBounds(to); pin(panel, to, true);
      }
    } else if (m.type === 'frame') {
      if (!m.rect) { frame.hide(); return; }
      const { x, y, width, height } = place(m.rect), size = { width: Math.round(width) + FRAME_PAD * 2, height: Math.round(height) + FRAME_PAD * 2 };
      frame.setBounds({ x: Math.round(x) - FRAME_PAD, y: Math.round(y) - FRAME_PAD, ...size });
      // 透明なウィンドウを重ねられない画面では、中が黒く塗られ、押す場所が見えなくなる。縁だけの形にしておく
      if (LINUX) frame.setShape([{ x: 0, y: 0, width: size.width, height: FRAME_PAD }, { x: 0, y: size.height - FRAME_PAD, width: size.width, height: FRAME_PAD }, { x: 0, y: 0, width: FRAME_PAD, height: size.height }, { x: size.width - FRAME_PAD, y: 0, width: FRAME_PAD, height: size.height }]);
      if (!frame.isVisible()) frame.showInactive(); pin(frame, { x: Math.round(x) - FRAME_PAD, y: Math.round(y) - FRAME_PAD, ...size });
    }
  });
  ipcMain.on('command', (_e, command) => toRunner({ type: 'command', command }));
  ipcMain.on('loaded', () => { if (latest) panel.webContents.send('state', latest, key); });
  panel.on('closed', () => { globalShortcut.unregisterAll(); toRunner({ type: 'command', command: { type: 'quit' } }); frame.destroy(); });
  app.on('window-all-closed', () => app.quit());

  await Promise.all([panel.loadFile(asset('panel.html')), frame.loadFile(asset('frame.html'))]);
  panel.showInactive(); pin(panel, home, true);
  toRunner({ type: 'ready', area: { x: workArea.x, y: workArea.y, width: workArea.width - PANEL_WIDTH, height: workArea.height, scale: MAC ? 1 : scaleFactor } });
}
