/** 準備や安全の条件を満たさず、何もせずに中止するとき */
export class AbortError extends Error {
  override name = 'AbortError';
  constructor(message: string, /** 人が次にすること */ readonly hints: string[] = [], readonly kind: 'safety' | 'preflight' | 'setup' = 'setup') { super(message); }
}
/** 人に「はい・いいえ」で聞くこと */
export interface Question { title: string; message: string; /** 「はい」のボタンの文言 */ yes: string; /** 「いいえ」のボタンの文言 */ no: string }
/** 専用のシミュレーターやエミュレーターがないとき。人が認めれば、その場で作れます。認められなければ、ふつうの中止と同じに扱います */
export class MissingDeviceError extends AbortError {
  override name = 'MissingDeviceError';
  constructor(message: string, hints: string[], /** 何を作るか。例: 専用のシミュレーター「Anomaly Hunt」 */ readonly what: string, /** 人が自分で作るときのコマンド */ readonly command: string, readonly question: Question, /** 作って、結果を一文で返します */ readonly create: () => Promise<string>) { super(message, hints, 'preflight'); }
}
/** アプリを起動する前なので、画面越しにはまだ確かめられないとき */
export class NotStartedError extends Error { override name = 'NotStartedError'; }
/** 自動判定の失敗 */
export class CheckError extends Error { override name = 'CheckError'; }
/** ページの切り替え中で、まだ答えられないとき。「対象がない」とは区別します */
export class BusyError extends Error { override name = 'BusyError'; constructor(message = 'ページの切り替えが終わりません') { super(message); } }
/** 人がパネルで止めたとき */
export class StopError extends Error { override name = 'StopError'; constructor() { super('停止しました'); } }

/** 項目が、この環境では確かめられないと自分で判断して、途中でやめたとき（t.skip） */
export class SkipError extends Error { override name = 'SkipError'; }

const shapes = new Map<string, RegExp>();
/** その文字の並びを、URL の中の形（%E3%81%82 や、空白を表す + ）が混ざっていても見つける */
const shapeOf = (secret: string) => {
  let re = shapes.get(secret); if (re) return re;
  const one = (c: string) => [[...Buffer.from(c)].map((b) => `%${[...b.toString(16).padStart(2, '0')].map((h) => /\d/.test(h) ? h : `[${h}${h.toUpperCase()}]`).join('')}`).join(''), c.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'), ...(c === ' ' ? ['\\+'] : [])].join('|');
  re = new RegExp([...secret].map((c) => `(?:${one(c)})`).join(''), 'g'); if (shapes.size > 500) shapes.clear(); shapes.set(secret, re); return re;
};
/** 伏せると決めた値を、文から消します */
export const maskWith = (secrets: Iterable<string>) => (s: string) => [...secrets].filter(Boolean).sort((a, b) => b.length - a.length).reduce((a, x) => a.replace(shapeOf(x), '（伏せた値）'), s);
/** 人に見せるところを、すべて伏せます。アプリの出力は、次にすることの欄に入ります */
export function maskError<T extends Error>(e: T, mask: (s: string) => string): T {
  e.message = mask(e.message); if (e.stack) e.stack = mask(e.stack);
  if (e instanceof AbortError) (e.hints as string[]).splice(0, Infinity, ...e.hints.map(mask));
  return e;
}
export const messageOf = (e: unknown): string => e instanceof Error ? e.message : String(e);

export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
    .finally(() => clearTimeout(timer));
}
export const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; } };
export const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
