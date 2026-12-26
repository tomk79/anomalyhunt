import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { OpenedStorage, Storage, StorageContext } from '../types.js';
import { AbortError } from './errors.js';

export const TEST_MARKER_PREFIX = 'anomalyhunt-test-only:';
const MARKER_FILE = '.anomalyhunt-test-only';

/** ライブラリの作業フォルダ。誤ってコミットされないように、中身全体を無視させます。 */
export async function workDir(projectDir: string, ...sub: string[]): Promise<string> {
  const root = path.join(projectDir, '.anomalyhunt');
  await mkdir(root, { recursive: true });
  // 作業フォルダ自体が外へのリンクだと、「この中だけを消す」という前提が崩れる
  if ((await lstat(root)).isSymbolicLink()) throw new AbortError(`${root} がシンボリックリンクなので中止しました`, ['リンクを外し、通常のフォルダにしてください'], 'safety');
  await writeFile(path.join(root, '.gitignore'), '*\n', { flag: 'wx' }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
  const dir = path.join(root, ...sub);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** 同じプロジェクトでの同時実行を防ぎます。一方のリセットが、もう一方のデータを消してしまうためです。 */
export async function lockProject(projectDir: string): Promise<() => Promise<void>> {
  const file = path.join(await workDir(projectDir), 'run.lock');
  for (let i = 0; i < 2; i++) {
    try { await writeFile(file, String(process.pid), { flag: 'wx' }); return () => rm(file, { force: true }); }
    catch (e: any) { if (e.code !== 'EEXIST') throw e; }
    const pid = Number(await readFile(file, 'utf8').catch(() => ''));
    let alive = false; try { if (pid) { process.kill(pid, 0); alive = true; } } catch (e: any) { alive = e.code === 'EPERM'; }
    if (alive) throw new AbortError('このプロジェクトの異変探しテストが、すでに動いています', [`先に、動いているほうを閉じてください（PID ${pid}）`], 'safety');
    await rm(file, { force: true });
  }
  throw new AbortError('同時に起動されたため、中止しました', ['もう一度実行してください'], 'safety');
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
    async open(projectDir): Promise<OpenedStorage> {
      const base = await realpath(await workDir(projectDir, 'storage'));
      const dir = path.join(base, name);
      await mkdir(dir, { recursive: true });
      const assertInside = async () => {
        if (await realpath(dir) !== dir) throw new AbortError(`テスト専用フォルダが、外を指しています: ${dir}`, ['シンボリックリンクを外してください'], 'safety');
      };
      await assertInside();
      const file = path.join(dir, MARKER_FILE);
      const read = async () => { try { return (await readFile(file, 'utf8')).trim(); } catch { return undefined; } };
      let marker = await read();
      if (!marker) {
        // 中身のあるフォルダに、後から目印を付けることはしない
        if ((await readdir(dir)).length) throw new AbortError(`目印のないフォルダに中身があるため、テスト専用と確認できません: ${dir}`, ['中身を確かめ、不要ならご自身で移動か削除をしてください'], 'safety');
        marker = TEST_MARKER_PREFIX + randomUUID();
        await writeFile(file, `${marker}\n`, { flag: 'wx' });
      }
      return {
        dir, marker, env: { [options.env]: dir }, browserOnly: false,
        readMarker: async () => { await assertInside(); return read(); },
        seenByApp: async (ctx) => {
          const seen = await options.seenByApp(ctx);
          if (typeof seen === 'string' && path.isAbsolute(seen) && await realpath(seen) === dir) return marker;
          return seen;
        },
        reset: async (ctx) => {
          await assertInside();
          for (const entry of await readdir(dir)) if (entry !== MARKER_FILE) await rm(path.join(dir, entry), { recursive: true, force: true });
          await options.seed?.(ctx);
        },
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

/** サーバーに何も保存せず、ブラウザの中だけに保存するアプリ用。 */
export function browserStorage(options: { /** サーバー側に保存しないと言える理由 */ reason: string }): Storage {
  if (!options?.reason) throw new Error('browserStorage には reason（サーバー側に保存しないと言える理由）が必要です');
  const marker = `${TEST_MARKER_PREFIX}browser`;
  return {
    kind: 'browser', name: `ブラウザの中だけ（${options.reason}）`, env: {},
    open: async () => ({ dir: '', marker, env: {}, browserOnly: true, readMarker: async () => marker, seenByApp: async () => marker, reset: async () => {} }),
  };
}
