// Windows でホームごと分けた Electron（ソースからの起動）に、アプリのコードより先に読み込みます。
// Windows では、環境変数を差し替えても、OS に尋ねる場所（ホームや書類）が普段のままのことがあります。その場所だけを、テスト専用のものに変えます
const { app } = require('electron'), path = require('node:path');
const home = process.env.ANOMALYHUNT_HOME; delete process.env.ANOMALYHUNT_HOME;
const PLACES = { home: '', appData: 'AppData/Roaming', desktop: 'Desktop', documents: 'Documents', downloads: 'Downloads', music: 'Music', pictures: 'Pictures', videos: 'Videos' };
if (home) for (const [name, at] of Object.entries(PLACES)) {
  let now = ''; try { now = app.getPath(name); } catch { /* その場所がないこともある */ }
  const way = now && path.relative(home, now);
  if (!now || way.startsWith('..') || path.isAbsolute(way)) app.setPath(name, path.join(home, at));
}
