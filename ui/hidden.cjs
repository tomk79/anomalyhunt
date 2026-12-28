// --headless のとき、アプリのコードより先に読み込みます。ウィンドウを透明にして、眺めなくてよい実行で作業のじゃまをしないようにします。
// 隠すと「見えていない」ことになり、製品の動きが変わるので、開いたまま透明にします
const { app } = require('electron');
app.setActivationPolicy?.('accessory');
app.on('browser-window-created', (_e, w) => { w.setOpacity(0); w.setIgnoreMouseEvents(true); });
