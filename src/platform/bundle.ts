import { access, open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { AbortError } from '../core/errors.js';
import { OS, run } from './os.js';

export const plist = async (file: string, key: string) => (await run('plutil', ['-extract', key, 'raw', '-o', '-', file])).stdout.trim();
const missing = (app: string) => new AbortError(`アプリがありません: ${app}`, ['targets の path と build を確かめてください']);

/** アプリの実行ファイル。macOS の .app なら、その中のもの */
export async function executableOf(app: string): Promise<string> {
  if (!app.endsWith('.app')) return app;
  await readFile(path.join(app, 'Contents', 'Info.plist')).catch(() => { throw missing(app); });
  return path.join(app, 'Contents', 'MacOS', await plist(path.join(app, 'Contents', 'Info.plist'), 'CFBundleExecutable'));
}
/** 実行ファイルが、あって、動かせるか */
export async function assertExecutable(file: string) {
  if (!await stat(file).then((s) => s.isFile(), () => false)) throw missing(file);
  if (OS !== 'windows') await access(file, 1).catch(() => { throw new AbortError(`アプリを実行する権限がありません: ${file}`, [`次のコマンドで付けられます: chmod +x ${JSON.stringify(file)}`]); });
}
/** 名前から、拡張子を除く */
export const bareName = (file: string) => path.basename(file).replace(/\.(app|exe|appimage)$/i, '');

/** Electron のアプリをまとめたファイル（app.asar）の中の package.json */
async function asarPackage(file: string): Promise<any> {
  const f = await open(file).catch(() => null); if (!f) return null;
  try {
    // 先頭に、中身の一覧の大きさと、一覧の JSON が並ぶ。続きが、ファイルの中身
    const head = Buffer.alloc(16); await f.read(head, 0, 16, 0); const size = head.readUInt32LE(4), length = head.readUInt32LE(12); if (length > 64 << 20) return null;
    const list = Buffer.alloc(length); await f.read(list, 0, length, 16); const at = JSON.parse(list.toString('utf8')).files?.['package.json']; if (!at?.size || at.size > 1 << 20) return null;
    const body = Buffer.alloc(at.size); await f.read(body, 0, at.size, 8 + size + Number(at.offset)); return JSON.parse(body.toString('utf8'));
  } catch { return null; } finally { await f.close(); }
}
/** 普段のデータの場所に付く、アプリの識別子と名前 */
export async function appNames(app: string): Promise<string[]> {
  if (app.endsWith('.app')) return [await plist(path.join(app, 'Contents', 'Info.plist'), 'CFBundleIdentifier').catch(() => { throw missing(app); }), bareName(app)];
  await assertExecutable(app); const resources = path.join(path.dirname(app), 'resources');
  const p = await asarPackage(path.join(resources, 'app.asar')) ?? await readFile(path.join(resources, 'app', 'package.json'), 'utf8').then((t) => JSON.parse(t), () => null);
  return [...new Set([p?.productName, p?.name, bareName(app)].filter((n) => typeof n === 'string' && n))];
}
