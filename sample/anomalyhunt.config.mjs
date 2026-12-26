import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig, fileStorage } from '@tomk79/anomalyhunt';

/** 「今日のひとこと」の代わりをするスタブ */
async function startQuoteStub() {
  const server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ text: '急がば回れ' })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { env: { QUOTE_URL: `http://127.0.0.1:${server.address().port}/` }, stop: () => { server.closeAllConnections(); server.close(); } };
}
const putNotes = (dir, texts) => writeFile(path.join(dir, 'notes.json'), JSON.stringify(texts.map((text, i) => ({ id: `n${i}`, text, done: false }))));

export default defineConfig({
  name: 'サンプル「メモ帳」',
  scenarios: './scenarios',
  app: {
    dev: { command: 'node server.mjs', url: 'http://127.0.0.1:4871/', env: { PORT: '4871' } },
    built: { command: 'node build.mjs && node server.mjs --dist', url: 'http://127.0.0.1:4872/', env: { PORT: '4872' } },
  },
  storage: fileStorage({
    env: 'DATA_DIR',
    // テスト専用フォルダに目印入りのメモを置き、アプリの API から同じ目印が読めるかを確かめる
    seenByApp: async ({ url, dir, marker }) => {
      await putNotes(dir, [marker]);
      const notes = await (await fetch(new URL('/api/notes', url))).json();
      return notes[0]?.text;
    },
    seed: ({ dir }) => putNotes(dir, ['本を返す', '電球を買う']),
  }),
  services: {
    quote: {
      local: { title: 'ローカルの代替', start: startQuoteStub, replaces: '「今日のひとこと」の取得', notCovered: '本物の応答の遅れと、文の長さのばらつき' },
      ...(process.env.SAMPLE_QUOTE_URL ? { sandbox: { title: 'テスト用の環境', env: { QUOTE_URL: process.env.SAMPLE_QUOTE_URL } } } : {}),
    },
  },
  features: [
    { feature: 'メモの追加', spec: 'SPEC.md 1', items: ['1-1'] },
    { feature: '済みの切り替え', spec: 'SPEC.md 2', items: ['1-2'] },
    { feature: 'メモの削除', spec: 'SPEC.md 3', items: ['1-3'] },
    { feature: '配色', spec: 'SPEC.md 4', items: ['2-1', '2-2'] },
    { feature: '今日のひとこと', spec: 'SPEC.md 5', items: ['3-1'] },
    { feature: '印刷', notTested: 'OS の印刷ダイアログを操作できないため' },
  ],
});
