import { access, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OS, type OsName } from './os.js';

/** 普段と同じように用意しておくフォルダ */
const FOLDERS: Record<OsName, string[]> = {
  macos: ['Library/Application Support', 'Documents', 'Downloads', 'Desktop', 'Pictures', 'Music', 'Movies'],
  linux: ['.config', '.local/share', '.local/state', '.cache', 'Documents', 'Downloads', 'Desktop', 'Pictures', 'Music', 'Videos'],
  windows: ['AppData/Roaming', 'AppData/Local/Temp', 'AppData/LocalLow', 'Documents', 'Downloads', 'Desktop', 'Pictures', 'Music', 'Videos'],
};
export async function furnishHome(home: string) {
  for (const f of FOLDERS[OS]) await mkdir(path.join(home, f), { recursive: true });
  // Linux では、この設定がないと、書類フォルダなどがホームフォルダそのものになる
  if (OS === 'linux') await writeFile(path.join(home, '.config', 'user-dirs.dirs'), Object.entries({ DOCUMENTS: 'Documents', DOWNLOAD: 'Downloads', DESKTOP: 'Desktop', PICTURES: 'Pictures', MUSIC: 'Music', VIDEOS: 'Videos' }).map(([k, v]) => `XDG_${k}_DIR="$HOME/${v}"\n`).join(''), { flag: 'wx' }).catch(() => {});
}

/** アプリに、テスト専用のフォルダをホームフォルダだと思わせる環境変数 */
export async function homeEnv(home: string, from: OsName = OS): Promise<Record<string, string>> {
  if (from === 'macos') return { HOME: home, CFFIXED_USER_HOME: home };
  if (from === 'windows') {
    const local = path.join(home, 'AppData', 'Local'), { root } = path.parse(home);
    // WebView2 は、アプリが保存先を決めていても、この環境変数を優先する
    return { USERPROFILE: home, HOMEDRIVE: root.replace(/[\\/]$/, ''), HOMEPATH: home.slice(root.length - 1), APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: local, WEBVIEW2_USER_DATA_FOLDER: path.join(local, 'WebView2') };
  }
  // 画面につなぐ許可証は、普段のホームフォルダにあることが多い。場所を伝えないと、画面を出せない
  const auth = process.env.XAUTHORITY ?? path.join(os.homedir(), '.Xauthority'), known = await access(auth).then(() => true, () => false);
  return {
    HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CACHE_HOME: path.join(home, '.cache'),
    // GNOME の設定（dconf）は、別のプロセスが普段の場所へ書く。テスト専用のフォルダの中のファイルに書かせる
    GSETTINGS_BACKEND: 'keyfile', ...(known ? { XAUTHORITY: auth } : {}),
  };
}
/** Linux のアプリに、読み上げの情報を出させ、本物の入力が届く画面につながせる環境変数。x11 が false なら、Wayland に直に出す */
export function linuxDisplayEnv(x11: boolean): Record<string, string | undefined> {
  return {
    ACCESSIBILITY_ENABLED: '1', QT_ACCESSIBILITY: '1', QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1', GTK_A11Y: 'atspi', NO_AT_BRIDGE: undefined,
    ...(x11 ? { GDK_BACKEND: 'x11', QT_QPA_PLATFORM: 'xcb', SDL_VIDEODRIVER: 'x11', WINIT_UNIX_BACKEND: 'x11', WAYLAND_DISPLAY: undefined,
      // 日本語は、完成した文字をそのまま打つ。変換の途中と受け取られないように、IME を使わせない
      GTK_IM_MODULE: 'gtk-im-context-simple', QT_IM_MODULE: 'simple', XMODIFIERS: '@im=none' } : { GDK_BACKEND: 'wayland', QT_QPA_PLATFORM: 'wayland', DISPLAY: undefined }),
  };
}
