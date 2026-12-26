// ビルドの代わりに、空行を除いて dist へ写します。
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const at = (...p) => path.join(import.meta.dirname, ...p);
await mkdir(at('dist'), { recursive: true });
for (const f of await readdir(at('app'))) await writeFile(at('dist', f), (await readFile(at('app', f), 'utf8')).replace(/^\s*\n/gm, ''));
