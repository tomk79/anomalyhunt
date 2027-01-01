import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AbortError, isAlive } from '../core/errors.js';
import { settled, userTemp } from './os.js';

/** 専用の端末は、1台のコンピューターに1つなので、別のプロジェクトの実行とも取り合わないようにします。 */
export async function claim(name: 'simulator' | 'emulator', title: string, folder?: string): Promise<() => Promise<void>> {
  folder ??= await userTemp();
  const file = path.join(folder, `anomalyhunt-${name}.pid`), mine = `${process.pid} ${randomUUID()}`, draft = `${file}.${randomUUID()}`;
  const take = async () => { try { await settled(() => link(draft, file)); return true; } catch (e: any) { if (e.code === 'EEXIST') return false; throw e; } };
  const read = () => settled(() => readFile(file, 'utf8')).catch(() => null);
  const busy = (why: string) => new AbortError(`${title}を、ほかの異変探しテストが使っています`, [why, `ほかに動いていなければ、このファイルを削除してください: ${file}`], 'preflight');
  await writeFile(draft, mine, { flag: 'wx' });
  try {
    if (!await take()) {
      const text = await read(), pid = Number(text?.split(' ')[0]);
      if (pid && isAlive(pid)) throw busy(`先に、動いているほうを閉じてください（PID ${pid}）`);
      // 終わった持ち主の印を外す役は1人だけ。外す直前に、同じ印のままかを確かめる
      const recovery = `${file}.recovery`;
      await settled(() => mkdir(recovery)).catch((e) => { throw e.code === 'EEXIST' ? new AbortError('同時に起動されたため、中止しました', [`もう一度実行してください。続くときは、このフォルダを削除してください: ${recovery}`], 'preflight') : e; });
      try { await settled(async () => { if (text !== null && await read() === text) await rm(file); }); } finally { await settled(() => rmdir(recovery)); } // 消すのをやり直すときも、同じ印のままかを確かめ直す
      if (!await take()) throw busy('もう一度実行してください');
    }
  } finally { await settled(() => rm(draft, { force: true })); }
  return () => settled(async () => { if (await read() === mine) await rm(file, { force: true }); });
}
