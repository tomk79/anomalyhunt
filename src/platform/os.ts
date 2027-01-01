import { execFile, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { delay } from '../core/errors.js';

export type OsName = 'macos' | 'windows' | 'linux';
export const OS_NAMES: OsName[] = ['macos', 'windows', 'linux'];
export const osOf = (platform: NodeJS.Platform = process.platform): OsName => platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux';
export const OS = osOf();
/**
 * Windows では、ほかのプロセスが消している途中や、ウイルス対策ソフトが調べている途中のファイルに触ると、「すでにある」や「ない」ではなく、権限などのエラーになる。
 * 少しの間だけ、やり直す。続くなら本当に使えないので、そのまま失敗にする
 */
export async function settled<T>(act: () => Promise<T>, windows = OS === 'windows', ms = 1000): Promise<T> {
  for (const until = Date.now() + ms; ; await delay(30)) try { return await act(); } catch (e: any) { if (!windows || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || Date.now() > until) throw e; }
}
export const OS_TITLE: Record<OsName, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
/** 人に見せる文での、いま使っているコンピューターの呼び名 */
export const THIS_PC = OS === 'macos' ? 'この Mac' : 'このコンピューター';

export const run = promisify(execFile);
/** 利用者ごとの一時フォルダ。環境変数 TMPDIR は起動のしかたで変わるので、実行どうしで見せ合うものには使わない */
export async function userTemp(): Promise<string> {
  if (OS === 'macos') return (await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'])).stdout.trim();
  // Linux の /tmp は、ほかの利用者と共用。名前がぶつかると書けないので、利用者ごとの場所を先に使う
  return OS === 'linux' ? process.env.XDG_RUNTIME_DIR || '/tmp' : os.tmpdir();
}

const signal = (pid: number, sig: NodeJS.Signals | 0) => { try { process.kill(pid, sig); return true; } catch (e: any) { return e.code === 'EPERM'; } };
/** 起動するときの条件。後で killGroup で、下のプロセスごと止められるようにします */
export const GROUPED = OS === 'windows' ? { windowsHide: true } : { detached: true };
/** GROUPED で起動したプロセスを、その下で動いているものごと止めます。wait があれば、まず終わるように頼み、その時間（ミリ秒）だけ待ちます */
export async function killGroup(child: ChildProcess, wait = 0) {
  const pid = child.pid; if (!pid) return;
  if (OS === 'windows') {
    // Windows には、まとめて終わるように頼む方法がない。親が先に終わると、下のプロセスをたどれなくなるので、始めから全部を止める
    if (child.exitCode === null && child.signalCode === null) await run('taskkill', ['/T', '/F', '/PID', String(pid)]).catch(() => {}); return;
  }
  if (wait) { signal(-pid, 'SIGTERM'); for (const until = Date.now() + wait; signal(-pid, 0) && Date.now() < until;) await delay(100); }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* 終わっている */ }
}
/** その番号のプロセスか、その下で動いているものが残っているか */
export async function groupAlive(pid: number): Promise<boolean> {
  if (OS !== 'windows') return signal(-pid, 0);
  if (signal(pid, 0)) return true;
  const { stdout } = await run('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | Measure-Object).Count`], { windowsHide: true }).catch(() => ({ stdout: '0' }));
  return Number(stdout.trim()) > 0;
}
