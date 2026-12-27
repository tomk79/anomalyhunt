/** 準備や安全の条件を満たさず、何もせずに中止するとき */
export class AbortError extends Error {
  override name = 'AbortError';
  constructor(message: string, /** 人が次にすること */ readonly hints: string[] = [], readonly kind: 'safety' | 'preflight' | 'setup' = 'setup') { super(message); }
}
/** 自動判定の失敗 */
export class CheckError extends Error { override name = 'CheckError'; }
/** ページの切り替え中で、まだ答えられないとき。「対象がない」とは区別します */
export class BusyError extends Error { override name = 'BusyError'; constructor(message = 'ページの切り替えが終わりません') { super(message); } }
/** 人がパネルで止めたとき */
export class StopError extends Error { override name = 'StopError'; constructor() { super('停止しました'); } }

export const messageOf = (e: unknown): string => e instanceof Error ? e.message : String(e);

export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
    .finally(() => clearTimeout(timer));
}
export const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; } };
export const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
