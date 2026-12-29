import { createInterface } from 'node:readline/promises';
import type { Question } from '../core/errors.js';

/** 端末で「はい・いいえ」を聞きます。y のほかは「いいえ」です。入力が閉じたとき（Ctrl+D）も「いいえ」です */
export async function askInTerminal(q: Question, signal: AbortSignal, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<boolean> {
  const rl = createInterface({ input, output });
  // 入力を待つ間も、Ctrl+C で止められるようにする
  rl.on('SIGINT', () => { rl.close(); process.kill(process.pid, 'SIGINT'); });
  // 閉じても question は答えを返さないので、自分で「いいえ」にする
  const closed = new Promise<string>((r) => rl.once('close', () => r('')));
  try { return /^y(es)?$/i.test((await Promise.race([rl.question(`\n${q.title}\n${q.message}\n${q.yes}なら y、${q.no}なら n を入力してください [y/N]: `, { signal }), closed])).trim()); }
  finally { rl.close(); }
}
