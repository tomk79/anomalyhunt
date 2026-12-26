// サンプルアプリのサーバー。異変探しテストのための処理は、何も入っていません。
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

const root = path.join(import.meta.dirname, process.argv.includes('--dist') ? 'dist' : 'app');
const dataDir = process.env.DATA_DIR ?? path.join(import.meta.dirname, 'data');
const file = path.join(dataDir, 'notes.json');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const load = async () => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return []; } };
const save = async (notes) => { await mkdir(dataDir, { recursive: true }); await writeFile(file, JSON.stringify(notes)); };

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const json = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  try {
    if (pathname === '/api/quote') {
      const r = await fetch(process.env.QUOTE_URL, { signal: AbortSignal.timeout(3000) }).catch(() => null);
      return r?.ok ? json(await r.json()) : json({}, 502);
    }
    if (pathname.startsWith('/api/notes')) {
      let notes = await load(); const id = pathname.split('/')[3];
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      if (req.method === 'POST' && !process.env.SAMPLE_BUG) notes.unshift({ id: randomUUID(), text: body.text, done: false });
      if (req.method === 'PATCH') notes = notes.map((n) => n.id === id ? { ...n, done: body.done } : n);
      if (req.method === 'DELETE') notes = notes.filter((n) => n.id !== id);
      if (req.method !== 'GET') await save(notes);
      return json(notes);
    }
    const target = path.join(root, pathname === '/' ? 'index.html' : pathname);
    if (!target.startsWith(root + path.sep)) throw new Error('外のファイルです');
    const content = await readFile(target);
    res.writeHead(200, { 'content-type': `${TYPES[path.extname(target)]}; charset=utf-8`, 'cache-control': 'no-store' }); res.end(content);
  } catch { res.writeHead(404); res.end(); }
}).listen(Number(process.env.PORT), '127.0.0.1');
