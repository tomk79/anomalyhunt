import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Rect } from '../types.js';
import { AbortError } from '../core/errors.js';
import { encodePng, parseBmp, type Bitmap } from './bitmap.js';
import { AgentHelper, LINUX_HINTS, type Helper } from './helper.js';
import * as mac from './mac.js';
import { MacHelper } from './mac-helper.js';
import { OS } from './os.js';

/** 画面とウィンドウに触れるための、OS ごとの違いを隠す窓口。macOS は OS のコマンドを、Linux と Windows は常駐する操作役を使います */
export interface DesktopWindow { id: number; /** 持ち主のアプリのプロセス */ pid: number; owner: string; title: string; bounds: Rect }

let folder = process.cwd(), shared: Promise<AgentHelper> | undefined;
/** 画面を読むだけの操作役。何度も使うので、1つを使い回す。dir は、操作役を置くプロジェクトのフォルダ */
async function agent(dir?: string): Promise<AgentHelper> {
  if (dir) folder = dir;
  const now = await shared?.catch(() => undefined); if (now?.alive) return now;
  return shared = AgentHelper.start(folder);
}
/** アプリの操作役を動かします。why は、使えないときに伝える、要る理由です */
export async function openHelper(dir: string, why?: string): Promise<Helper> {
  if (OS === 'macos') return MacHelper.open(dir, why);
  folder = dir; const helper = await AgentHelper.start(dir), { atspi, atspiError } = helper.abilities;
  if (!atspi) { helper.close(); throw new AbortError(`読み上げの仕組み（AT-SPI）を使えません（${why ?? 'アプリの画面・ダイアログ・メニューを読み、押すため'}）`, [atspiError, ...permissionHints('accessibility')], 'preflight'); }
  if (await helper.call<boolean>('locked').catch(() => false)) { helper.close(); throw lockedError(); }
  return helper;
}
/** この画面で、本物のマウスとキーボードを使え、ウィンドウの位置が分かるか。Linux の、XWayland のない Wayland だけが false */
export const canPoint = async (dir?: string) => OS !== 'linux' || (await agent(dir)).abilities.x11;

/** Linux の、ウィンドウを並べて表示する画面（sway・i3）で、位置を変えられるように浮かせ、to（左上の x・y と、幅・高さ）へ置きます。答えは、選んだウィンドウの番号。ほかの画面では、何もせず false */
export const float = async (which: ({ xid: number } | { pid: number } | { owner: string; /** ウィンドウが2つ以上あるときに選ぶ、題名の始まり */ title?: string; /** その中から選ぶ、いまの位置と大きさ */ near?: number[] }) & { to?: number[] }) => OS === 'linux' && !!(process.env.SWAYSOCK || process.env.I3SOCK) && await canPoint() && (await agent()).call<number[] | false>('float', which);

/** 画面に出ているウィンドウ。手前から順 */
export const listWindows = async (): Promise<DesktopWindow[]> => OS === 'macos' ? mac.listWindows() : (await agent()).call('list');
/** つないでいる画面の、メニューバーやタスクバーを除いた範囲 */
export const screenRects = async (): Promise<Rect[]> => OS === 'macos' ? mac.screenRects() : (await agent()).call('screens');
export const screenLocked = async (): Promise<boolean> => OS === 'macos' ? mac.screenLocked() : (await agent()).call<boolean>('locked').catch(() => false);
export const lockedError = (more: string[] = []) => OS === 'macos' ? mac.lockedError(more) : new AbortError('画面がロックされているため、アプリの画面を読めません', ['ロックを解除して、もう一度実行してください', '実行中に自動でロックされるときは、OS の設定で、画面をロックするまでの時間を延ばしてください', ...more], 'preflight');
/** アプリの部品を読み、押せるか。Windows では許可が要らない */
export const canControlUi = async (dir?: string): Promise<boolean> => OS === 'macos' ? mac.canControlUi() : OS === 'windows' || (await agent(dir)).abilities.atspi;
/** ほかのアプリのウィンドウを撮影できるか */
export const canCaptureScreen = async (dir?: string): Promise<boolean> => OS === 'macos' ? mac.canCaptureScreen() : canPoint(dir);
/** 権限や部品が足りないときの直し方 */
export function permissionHints(kind: 'accessibility' | 'screen'): string[] {
  if (OS === 'macos') return mac.permissionHints(kind);
  if (OS === 'windows') return ['管理者として動いているアプリは、管理者として開いた端末からでないと操作できません'];
  return kind === 'accessibility' ? ['次のものを入れてください', ...LINUX_HINTS] : ['Wayland の画面では、XWayland を入れて、環境変数 DISPLAY のある端末から実行してください（GNOME・KDE には、始めから入っています）'];
}

const intoFile = async <T>(name: string, body: (file: string) => Promise<T>): Promise<T> => { const dir = await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-')); try { return await body(path.join(dir, name)); } finally { await rm(dir, { recursive: true, force: true }); } };
/** 渡した操作役で、ウィンドウを PNG に写します */
export const shoot = async (helper: Helper, id: number): Promise<Buffer> => intoFile('w.bmp', async (file) => { await helper.call('capture', { window: id, file }); return encodePng(parseBmp(await readFile(file))); });
/** ほかのウィンドウに隠れていても、そのウィンドウだけを写します */
export const captureWindow = async (id: number): Promise<Bitmap> => OS === 'macos' ? mac.captureWindow(id) : intoFile('w.bmp', async (file) => { await (await agent()).call('capture', { window: id, file }); return parseBmp(await readFile(file)); });
export const captureWindowPng = async (id: number): Promise<Buffer> => OS === 'macos' ? mac.captureWindowPng(id) : encodePng(await captureWindow(id));

/** ウィンドウの位置を追い続けるもの。ウィンドウが見えないときは null です。 */
export interface Tracker { bounds: Rect | null; readonly window: DesktopWindow; stop(): void }
class AgentTracker implements Tracker {
  bounds: Rect | null; private on = true;
  constructor(readonly window: DesktopWindow) { this.bounds = window.bounds; void this.follow(); }
  private async follow() {
    while (this.on) {
      await new Promise<void>((r) => { setTimeout(r, 150).unref(); }); if (!this.on) return;
      const all = await listWindows().catch(() => null); if (this.on) this.bounds = all?.find((w) => w.id === this.window.id)?.bounds ?? null;
    }
  }
  stop() { this.on = false; }
}
export const track = (w: DesktopWindow): Tracker => OS === 'macos' ? new mac.WindowTracker(w) : new AgentTracker(w);

/** 操作パネルが答える画面の範囲。scale は、その座標の1が、操作役の座標（本当の画素）のいくつか。macOS では、いつも同じ */
export interface Area extends Rect { scale?: number }
/** 操作役の座標での範囲 */
/** 操作役に渡す、アプリを置く範囲。はみ出したダイアログを寄せるときに使う */
export const areaOf = (area: Area) => { const r = nativeArea(area); return [r.x, r.y, r.width, r.height].map(Math.round); };
export const nativeArea = ({ scale = 1, x, y, width, height }: Area): Rect => ({ x: x * scale, y: y * scale, width: width * scale, height: height * scale });
/** 操作役の座標の範囲に付ける印。枠を出す側が、画面の拡大を見て直す */
export const inPixels = <T extends Rect | null>(r: T): T => r && OS !== 'macos' ? { ...r, pixels: true } : r;
