import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AbortError, isAlive, messageOf } from '../core/errors.js';
import { workDir } from '../core/storage.js';

export const NATIVE = fileURLToPath(new URL('../../native/', import.meta.url));
const exists = (p: string) => access(p).then(() => true, () => false);
/**
 * 操作役を、手元の開発ツールでビルドします。結果は `.anomalyhunt/tools/` に残し、元のコードが変わるまで使い回します。
 * 途中で止まったものを使わないように、別の名前で作り終えてから置き換えます。
 */
export async function buildTool(projectDir: string, name: 'ios' | 'android' | 'macos' | 'windows', salt: string, build: (source: string, out: string) => Promise<void>): Promise<string> {
  const source = path.join(NATIVE, name); const hash = createHash('sha256').update(salt);
  for (const f of (await readdir(source, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).sort()) if (!f.includes('xcuserdata')) hash.update(await readFile(f));
  const tools = await workDir(projectDir, 'tools'); const dest = path.join(tools, `${name}-${hash.digest('hex').slice(0, 12)}`);
  if (await exists(dest)) return dest;
  const draft = `${dest}.${process.pid}`; await mkdir(draft);
  try { await build(source, draft); await rename(draft, dest).catch(async (e) => { if (!await exists(dest)) throw e; }); }
  catch (e: any) { throw new AbortError(`画面の操作役（${name}）をビルドできませんでした`, [String(e.stderr || e.stdout || messageOf(e)).trim().split('\n').filter((l) => /error|エラー/i.test(l)).slice(0, 5).join('\n') || messageOf(e).slice(0, 500)], 'preflight'); }
  finally { await rm(draft, { recursive: true, force: true }); }
  // 前の版と、途中で止まった作りかけは、もう使わない
  for (const f of await readdir(tools)) { const m = f.match(/^([a-z]+)-[0-9a-f]{12}(?:\.(\d+))?$/); if (m?.[1] === name && f !== path.basename(dest) && !(m[2] && isAlive(Number(m[2])))) await rm(path.join(tools, f), { recursive: true, force: true }).catch(() => {}); }
  return dest;
}
