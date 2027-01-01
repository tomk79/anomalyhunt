import { createServer } from 'node:http';
import { ChromiumSurface } from '../dist/surfaces/chromium.js';
import { drive } from './helper.mjs';

/** 手元だけの見本のサーバー。answers は、パスごとの答え。文字ならページ、関数なら自分で答える */
export async function serve(t, answers) {
  const server = createServer((q, r) => {
    const a = answers[q.url.split('?')[0]]; if (typeof a === 'function') return a(q, r);
    r.writeHead(a === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }); r.end(a === undefined ? 'なし' : `<!doctype html><meta charset=utf-8><link rel=icon href="data:,">${a}`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); server.closeAllConnections(); });
  const { port } = server.address(); return { port, url: `http://127.0.0.1:${port}/` };
}
/** 本物の Chrome で、見本のサーバーのページを開く */
export async function openChrome(t, url, { view = 'pc', headless = true, args, arrange, timeout = 10_000, path = '', dir } = {}) {
  const s = new ChromiumSurface(view, args); t.after(() => s.close());
  await s.launch({ url, area: { x: 0, y: 30, width: 1100, height: 850 }, headless }); await s.arrange(arrange); await s.open(new URL(path, url).href);
  return { s, ...drive(s, { env: { target: 'x', view, services: {}, url }, timeout, dir }) };
}
export const pause = (ms) => new Promise((r) => setTimeout(r, ms));
