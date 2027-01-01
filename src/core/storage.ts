import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { OpenedStorage, Storage, StorageContext } from '../types.js';
import { settled } from '../platform/os.js';
import { AbortError, isAlive } from './errors.js';

export const TEST_MARKER_PREFIX = 'anomalyhunt-test-only:';
const MARKER_FILE = '.anomalyhunt-test-only';

const UNFINISHED = 'unfinished';

/**
 * ライブラリの作業フォルダ。誤ってコミットされないように、中身全体を無視させます。
 * 途中の階層がリンクだと、「この中だけを消す」という前提が崩れるので、何かを作る前に1段ずつ確かめます。
 */
export async function workDir(projectDir: string, ...sub: string[]): Promise<string> {
  let dir = await realpath(projectDir);
  for (const name of ['.anomalyhunt', ...sub]) {
    dir = path.join(dir, name);
    await mkdir(dir).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    if (!(await lstat(dir)).isDirectory()) throw new AbortError(`${dir} が通常のフォルダではないため、中止しました`, ['シンボリックリンクなどを外し、通常のフォルダにしてください'], 'safety');
    if (name === '.anomalyhunt') await writeFile(path.join(dir, '.gitignore'), '*\n', { flag: 'wx' }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
  }
  return dir;
}

/** 同じプロジェクトでの同時実行を防ぎます。一方のリセットが、もう一方のデータを消してしまうためです。 */
export async function lockProject(projectDir: string): Promise<() => Promise<void>> {
  const dir = await workDir(projectDir); const file = path.join(dir, 'run.lock');
  const mine = `${process.pid} ${randomUUID()}`;
  const draft = path.join(dir, `run.lock.${randomUUID()}`);
  // 別名で書き終えてから名前を付ける。ほかから見て「中身がまだないロック」の瞬間を作らない
  const take = async () => { try { await settled(() => link(draft, file)); return true; } catch (e: any) { if (e.code === 'EEXIST') return false; throw e; } };
  const read = () => settled(() => readFile(file, 'utf8')).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
  const ownerOf = (text: string) => /^([1-9]\d*) [\w-]+$/.exec(text)?.[1];
  await writeFile(draft, mine, { flag: 'wx' });
  try {
    if (!await take()) {
      const text = await read(); const pid = text === null ? undefined : ownerOf(text);
      // 読めないロックを「持ち主なし」とみなさない
      if (text !== null && !pid) throw new AbortError('実行中かどうかを確かめられないため、中止しました', [`ほかに動いていなければ、このファイルを削除してください: ${file}`], 'safety');
      if (pid && isAlive(Number(pid))) throw new AbortError('このプロジェクトの異変探しテストが、すでに動いています', [`先に、動いているほうを閉じてください（PID ${pid}）`, `動いていなければ、このファイルを削除してください: ${file}`], 'safety');
      // 終わった持ち主のロックを外す役は1人だけ。外す直前に、同じロックのままかを確かめる
      const recovery = path.join(dir, 'run.lock.recovery');
      await settled(() => mkdir(recovery)).catch((e) => { throw e.code === 'EEXIST' ? new AbortError('同時に起動されたため、中止しました', [`もう一度実行してください。続くときは、このフォルダを削除してください: ${recovery}`], 'safety') : e; });
      try { await settled(async () => { if (text !== null && await read() === text) await rm(file); }); } finally { await settled(() => rmdir(recovery)); } // 消すのをやり直すときも、同じ印のままかを確かめ直す
      if (!await take()) throw new AbortError('同時に起動されたため、中止しました', ['もう一度実行してください'], 'safety');
    }
  } finally { await settled(() => rm(draft, { force: true })); }
  return () => settled(async () => { if (await read() === mine) await rm(file, { force: true }); });
}

/**
 * リセットと準備の間だけ置く、未完了の印。外部の処理は、こちらのプロセスが終わっても続くことがあります。
 * 印が残っていれば、いつ書き込まれるか分からないので、人が確かめるまで始めません。
 */
export async function markUnfinished(projectDir: string, what: string): Promise<() => Promise<void>> {
  const file = path.join(await workDir(projectDir), UNFINISHED);
  await writeFile(file, `${what} ${new Date().toISOString()}\n`, { flag: 'wx' });
  return () => rm(file, { force: true });
}
export async function assertFinished(projectDir: string): Promise<void> {
  const file = path.join(await workDir(projectDir), UNFINISHED);
  const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
  if (text !== null) throw new AbortError('前回のリセットか準備が、終わらないまま中断されています。後から書き込まれるおそれがあるため、何も消さずに中止しました', [
    `中断された処理: ${text.trim() || '不明'}`, 'データベースなど、外部の処理が残っていないことを確かめてください', `確かめたら、このファイルを削除すると始められます: ${file}`], 'safety');
}

export interface TestFolder { dir: string; marker: string; read(): Promise<string | undefined>; assertInside(): Promise<void>; /** 目印を残して、中身を消します */ clear(): Promise<void> }
/** `.anomalyhunt/storage/` の中の、テスト専用フォルダ。消してよいのは、この中だけです。 */
export async function testFolder(projectDir: string, name: string): Promise<TestFolder> {
  const dir = await workDir(projectDir, 'storage', name);
  const assertInside = async () => {
    // 確認の後で差し替えられることもあるので、消す直前にも、途中の階層を含めて確かめる
    if (await workDir(projectDir, 'storage', name) !== dir || await realpath(dir) !== dir) throw new AbortError(`テスト専用フォルダが、外を指しています: ${dir}`, ['シンボリックリンクを外してください'], 'safety');
  };
  const file = path.join(dir, MARKER_FILE);
  const read = async () => { try { return (await readFile(file, 'utf8')).trim(); } catch { return undefined; } };
  let marker = await read();
  if (!marker) {
    // 中身のあるフォルダに、後から目印を付けることはしない
    if ((await readdir(dir)).length) throw new AbortError(`目印のないフォルダに中身があるため、テスト専用と確認できません: ${dir}`, ['中身を確かめ、不要ならご自身で移動か削除をしてください'], 'safety');
    marker = TEST_MARKER_PREFIX + randomUUID();
    await writeFile(file, `${marker}\n`, { flag: 'wx' });
  }
  const expected = marker;
  return { dir, marker, read, assertInside, async clear() {
    await assertInside();
    if (await read() !== expected) throw new AbortError(`テスト専用フォルダの目印が変わったため、何も消さずに中止しました: ${dir}`, [], 'safety');
    for (const entry of await readdir(dir)) if (entry !== MARKER_FILE) await rm(path.join(dir, entry), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } };
}

interface FileStorageOptions {
  /** テスト専用フォルダのパスを、アプリへ渡す環境変数の名前 */
  env: string;
  /** 複数の保存先を使い分けるときの名前。既定は 'default' */
  name?: string;
  /**
   * 動いているアプリが、本当にこのフォルダを使っているかを確かめるための関数。
   * アプリが名乗った保存先のパスか、アプリ越しに読んだ目印（ctx.marker）を返します。
   */
  seenByApp: (ctx: StorageContext) => Promise<unknown> | unknown;
  /** リセット後に初期データを置きます */
  seed?: (ctx: StorageContext) => Promise<void> | void;
}

/** ファイルに保存するアプリ用。`.anomalyhunt/storage/` の中に、テスト専用フォルダを作ります。 */
export function fileStorage(options: FileStorageOptions): Storage {
  const name = options.name ?? 'default';
  if (!/^[\w-]+$/.test(name)) throw new Error(`fileStorage の name は英数字・_・- だけにしてください: ${name}`);
  return {
    kind: 'file', name: `テスト専用フォルダ（${name}）`, env: {},
    async open(projectDir, instance): Promise<OpenedStorage> {
      const { dir, marker, read, assertInside, clear } = await testFolder(projectDir, instance ? `${name}--${instance}` : name);
      return {
        dir, marker, env: { [options.env]: dir }, browserOnly: false,
        readMarker: async () => { await assertInside(); return read(); },
        seenByApp: async (ctx) => {
          const seen = await options.seenByApp(ctx);
          if (typeof seen === 'string' && path.isAbsolute(seen) && await realpath(seen) === dir) return marker;
          return seen;
        },
        reset: async () => { await clear(); },
        seed: async (ctx) => { await options.seed?.(ctx); },
      };
    },
  };
}

interface CustomStorageOptions {
  name: string;
  /** テスト専用の保存先に、あらかじめ人かエージェントが書いておいた目印。'anomalyhunt-test-only:' で始めます */
  marker: string;
  env?: Record<string, string>;
  /** 保存先へ直接つないで、目印を読みます */
  readMarker: (ctx: StorageContext) => Promise<unknown> | unknown;
  /** 動いているアプリ越しに、同じ目印を読みます */
  seenByApp: (ctx: StorageContext) => Promise<unknown> | unknown;
  /** 初期状態へ戻します。2つの目印が一致したときだけ呼ばれます */
  reset: (ctx: StorageContext) => Promise<void> | void;
}

/** データベースなど。目印の用意・読み方・リセットを書きます。 */
export function customStorage(options: CustomStorageOptions): Storage {
  if (!options.marker?.startsWith(TEST_MARKER_PREFIX) || options.marker.length <= TEST_MARKER_PREFIX.length) {
    throw new Error(`customStorage の marker は '${TEST_MARKER_PREFIX}名前' の形にしてください`);
  }
  for (const k of ['readMarker', 'seenByApp', 'reset'] as const) if (typeof options[k] !== 'function') throw new Error(`customStorage には ${k} が必要です`);
  return {
    kind: 'custom', name: options.name, env: options.env ?? {},
    async open() {
      return {
        dir: '', marker: options.marker, env: options.env ?? {}, browserOnly: false,
        readMarker: async (ctx) => options.readMarker(ctx),
        seenByApp: async (ctx) => options.seenByApp(ctx),
        reset: async (ctx) => { await options.reset(ctx); },
      };
    },
  };
}

/** サーバーに何も保存せず、アプリ自身の保存場所だけを使うネイティブアプリ用。分けられているかは、実行先ごとの仕組みで確かめます。 */
export function appStorage(options: { /** ほかの場所（サーバー・書類フォルダなど）に保存しないと言える理由 */ reason: string; /** リセット後に、初期データを置きます。場所は ctx.appDir です */ seed?: (ctx: StorageContext) => Promise<void> | void }): Storage {
  if (!options?.reason) throw new Error('appStorage には reason（ほかの場所に保存しないと言える理由）が必要です');
  const base = browserStorage(options);
  return { ...base, kind: 'app', name: `アプリ自身の保存場所だけ（${options.reason}）`, open: async (dir) => ({ ...await base.open(dir), seed: async (ctx) => { await options.seed?.(ctx); } }) };
}

/** サーバーに何も保存せず、ブラウザの中だけに保存するアプリ用。 */
export function browserStorage(options: { /** サーバー側に保存しないと言える理由 */ reason: string }): Storage {
  if (!options?.reason) throw new Error('browserStorage には reason（サーバー側に保存しないと言える理由）が必要です');
  const marker = `${TEST_MARKER_PREFIX}browser`;
  return {
    kind: 'browser', name: `ブラウザの中だけ（${options.reason}）`, env: {},
    open: async () => ({ dir: '', marker, env: {}, browserOnly: true, readMarker: async () => marker, seenByApp: async () => marker, reset: async () => {} }),
  };
}
