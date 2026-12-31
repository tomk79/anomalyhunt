// Linux のアプリの中で動かします。entry で起動するときは、アプリのコードより先に読み込みます。
// Electron は、OS のダイアログを GTK で描きますが、その部品を読み上げの仕組みに伝えません。開いているダイアログの文言とボタンを、ファイルに書き出します。
// 閉じるまで止まるダイアログの間は、アプリに尋ねても答えないので、開く前に書いておきます。ダイアログそのものは、OS のものをそのまま使います
function prepare({ app, dialog, safeStorage }, { file, keys, pick, tiler }) {
  if (globalThis.anomalyhuntBoxes) return; globalThis.anomalyhuntBoxes = true;
  // ホームを差し替えたときは、普段の鍵の保管場所を使わない。代わりの鍵を使うと伝えないと、safeStorage が例外を出す
  if (keys) { try { safeStorage.setUsePlainTextEncryption(true); } catch { /* 古い Electron にはない */ } }
  // ウィンドウを並べて表示する画面（sway・i3）では、浮かせてから、管理役に頼まないと、アプリの決めた位置と大きさにならない
  if (tiler) {
    const { execFile } = process.getBuiltinModule('node:child_process');
    // 管理役の数え方には、縁と題名の帯が入る。結果を見て、その分を足し直す
    const ask = (w, want, to, left) => { if (!w.isDestroyed()) w.anomalyhuntAsked = new Promise((asked) => execFile(tiler, [`[id=${w.getNativeWindowHandle().readUInt32LE()}] floating enable, resize set ${to.width} px ${to.height} px, move absolute position ${to.x} px ${to.y} px`], () => { asked(); setTimeout(() => {
      if (!left || w.isDestroyed() || w.anomalyhuntWant !== want) return; const now = w.getBounds(), off = ['x', 'y', 'width', 'height'].map((k) => [k, want[k] - now[k]]); if (off.every(([, d]) => !d)) return;
      // 差が大きいのは、まだ反映されていないため。同じことを頼み直す
      ask(w, want, off.some(([, d]) => Math.abs(d) > 60) ? want : Object.fromEntries(off.map(([k, d]) => [k, to[k] + d])), left - 1);
    }, 150); })); };
    globalThis.anomalyhuntPin = (w, want = w.getBounds()) => { w.anomalyhuntWant = want; ask(w, want, want, 8); };
    // この知らせは、アプリの指定した位置が入る前に届く。作り終わるのを待って控える。後で出すウィンドウは、出したときの位置を使う
    app.on('browser-window-created', (_e, w) => { let own; const pin = () => globalThis.anomalyhuntPin(w, own ??= w.getBounds()); queueMicrotask(() => { if (!w.isDestroyed() && w.isVisible()) own = w.getBounds(); }); w.once('show', () => { queueMicrotask(pin); }); });
  }
  // 本物のマウスが使えない画面（XWayland のない Wayland）では、開いているダイアログを、選ばれたボタンの答えで閉じる
  const closers = new Map(); globalThis.anomalyhuntPick = (id, i) => closers.get(id)?.(i) ?? false;
  const { writeFileSync, renameSync } = process.getBuiltinModule('node:fs'); let open = [], last = 0;
  // 書いている途中のものを読ませない
  const save = () => { try { writeFileSync(`${file}.new`, JSON.stringify(open)); renameSync(`${file}.new`, file); return ''; } catch (e) { return String(e?.message ?? e); } };
  for (const name of ['showMessageBox', 'showMessageBoxSync', 'showErrorBox']) {
    const own = dialog[name]; if (typeof own !== 'function') continue;
    dialog[name] = function (...a) {
      const o = name === 'showErrorBox' ? { title: a[0], message: a[0], detail: a[1] } : a.find((x) => x && typeof x === 'object' && 'message' in x) ?? {};
      const box = { id: ++last, title: String(o.title ?? ''), texts: [o.message, o.detail].filter((x) => typeof x === 'string' && x), buttons: o.buttons?.length ? o.buttons.map(String) : ['OK'] };
      const done = () => { open = open.filter((b) => b !== box); save(); }; open.push(box);
      // 控えを残せないまま開くと、伏せる値が映っていても気づけない
      const why = save(); if (why) { open.pop(); throw new Error(`anomalyhunt: ダイアログの控えを書けないため、開きません（${why}）`); }
      let chosen; const stop = pick && name === 'showMessageBox' && a.includes(o) ? new AbortController() : null;
      if (stop) { a = a.map((x) => x === o ? { ...o, signal: o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal } : x); closers.set(box.id, (i) => { chosen = i; stop.abort(); return true; }); }
      let out; try { out = own.apply(this, a); } catch (e) { done(); throw e; } if (typeof out?.then === 'function') out.then(done, done); else done();
      return stop ? out.then((r) => { closers.delete(box.id); return chosen === undefined ? r : { ...r, response: chosen }; }) : out;
    };
  }
  const why = save(); if (why) throw new Error(`anomalyhunt: ダイアログの控えを書けません（${why}）`);
}
module.exports = prepare;
const given = process.versions.electron && process.env.ANOMALYHUNT_LINUX;
if (given) { delete process.env.ANOMALYHUNT_LINUX; prepare(require('electron'), JSON.parse(given)); }
