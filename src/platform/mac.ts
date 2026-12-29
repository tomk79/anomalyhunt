import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Rect } from '../types.js';
import { AbortError } from '../core/errors.js';

export const run = promisify(execFile);
/** 利用者ごとの一時フォルダ。環境変数 TMPDIR は起動のしかたで変わるので、実行どうしで見せ合うものには使わない */
export const userTemp = async () => (await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'])).stdout.trim();
const jxa = async (script: string, ...args: string[]) => (await run('osascript', ['-l', 'JavaScript', '-e', script, ...args], { timeout: 15_000 })).stdout.trim();

export interface MacWindow { id: number; /** 持ち主のアプリのプロセス */ pid: number; owner: string; title: string; bounds: Rect }
const LIST = `ObjC.import('CoreGraphics');ObjC.import('Foundation');ObjC.import('unistd');
function windows(){return ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0))).filter(w=>w.kCGWindowLayer===0).map(w=>({id:w.kCGWindowNumber,pid:w.kCGWindowOwnerPID,owner:w.kCGWindowOwnerName||'',title:w.kCGWindowName||'',bounds:{x:+w.kCGWindowBounds.X,y:+w.kCGWindowBounds.Y,width:+w.kCGWindowBounds.Width,height:+w.kCGWindowBounds.Height}}))}`;

export const listWindows = async (): Promise<MacWindow[]> => JSON.parse(await jxa(`${LIST}\nJSON.stringify(windows())`));

/** つないでいる画面の、メニューバーと Dock を除いた範囲。ウィンドウと同じく、主画面の左上を原点にします */
export async function screenRects(): Promise<Rect[]> {
  const { top, all } = JSON.parse(await jxa(`ObjC.import('AppKit');const s=$.NSScreen.screens,a=[];for(let i=0;i<s.count;i++){const f=s.objectAtIndex(i).visibleFrame;a.push([f.origin.x,f.origin.y,f.size.width,f.size.height])}JSON.stringify({top:s.objectAtIndex(0).frame.size.height,all:a})`)) as { top: number; all: number[][] };
  // AppKit は主画面の左下が原点で、上向きに増える
  return all.map(([x, y, width, height]) => ({ x, y: top - y - height, width, height }));
}
/** 「アクセシビリティ」の権限があるか。確認のダイアログは出しません。許可は、ターミナル（またはエディタ）を開き直すまで効きません */
export const canControlUi = async () => await jxa(`ObjC.import('ApplicationServices'); ObjC.bindFunction('AXIsProcessTrusted', ['bool', []]); $.AXIsProcessTrusted()`) === 'true';
const SETTINGS = { accessibility: ['アクセシビリティ', 'Privacy_Accessibility'], screen: ['画面収録とシステムオーディオ録音', 'Privacy_ScreenCapture'] } as const;
/** 権限がないときの直し方。許可しても、開き直すまで効かないことを必ず伝える */
export const permissionHints = (kind: keyof typeof SETTINGS) => [
  `設定場所: システム設定 > プライバシーとセキュリティ > ${SETTINGS[kind][0]}（端末で開くとき: open "x-apple.systempreferences:com.apple.preference.security?${SETTINGS[kind][1]}"）`,
  'このコマンドを実行しているターミナル（またはエディタ）を許可してください。一覧になければ「+」で足します',
  '許可は、そのアプリを終了して開き直すまで効きません。VS Code などのエディタは、中の端末を開き直すだけでは足りないので、アプリごと終了してください',
];
/** 「画面収録」の権限があるか。確認のダイアログは出しません。 */
export const canCaptureScreen = async () => await jxa(`ObjC.import('CoreGraphics'); ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]); $.CGPreflightScreenCaptureAccess()`) === 'true';

/** ロック中は、OS がほかのアプリの画面を見せない。「見つかりません」ではなく、本当の理由を伝える */
export const lockedError = (more: string[] = []) => new AbortError('Mac の画面がロックされているため、アプリの画面を読めません', ['ロックを解除して、もう一度実行してください', '実行中に自動でロックされるときは、システム設定 > ロック画面 で、ディスプレイがオフになるまでの時間を延ばしてください', ...more], 'preflight');
export const screenLocked = async () => /<key>CGSSessionScreenIsLocked<\/key>\s*<true/.test((await run('ioreg', ['-n', 'Root', '-d1', '-a']).catch(() => ({ stdout: '' }))).stdout);
/** ウィンドウの位置を追い続けます。ウィンドウが見えないときは null です。 */
export class WindowTracker {
  bounds: Rect | null;
  private child: ChildProcess;
  constructor(readonly window: MacWindow) {
    this.bounds = window.bounds;
    // 親が先に終わったときは、自分で終わる
    this.child = spawn('osascript', ['-l', 'JavaScript', '-e', `${LIST}\nfunction run(a){const id=+a[0];while($.getppid()>1){const w=windows().find(w=>w.id===id);console.log(JSON.stringify(w?w.bounds:null));$.usleep(150000)}}`, String(window.id)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let buffer = '';
    this.child.stderr!.on('data', (d) => {
      const lines = (buffer + d).split('\n'); buffer = lines.pop()!;
      const line = lines.at(-1); if (line) try { this.bounds = JSON.parse(line); } catch { /* 途中の行 */ }
    });
    this.child.on('exit', () => { this.bounds = null; });
  }
  stop() { this.child.kill(); }
}

export interface Bitmap { width: number; height: number; at(x: number, y: number): [number, number, number] }
export function parseBmp(b: Buffer): Bitmap {
  if (b.toString('latin1', 0, 2) !== 'BM') throw new Error('BMP ではありません');
  const offset = b.readUInt32LE(10); const width = b.readInt32LE(18); const h = b.readInt32LE(22); const bpp = b.readUInt16LE(28) / 8;
  if (bpp !== 3 && bpp !== 4) throw new Error(`未対応の BMP です（${bpp * 8}bit）`);
  const height = Math.abs(h); const stride = Math.ceil((width * bpp) / 4) * 4;
  return { width, height, at: (x, y) => { const i = offset + (h > 0 ? height - 1 - y : y) * stride + x * bpp; return [b[i + 2], b[i + 1], b[i]]; } };
}
export async function captureWindow(id: number): Promise<Bitmap> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-'));
  try {
    const file = path.join(dir, 'w.bmp');
    await run('screencapture', ['-x', '-o', '-t', 'bmp', `-l${id}`, file], { timeout: 10_000 });
    return parseBmp(await readFile(file));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function captureWindowPng(id: number): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'anomalyhunt-'));
  try { const file = path.join(dir, 'w.png'); await run('screencapture', ['-x', '-o', '-t', 'png', `-l${id}`, file], { timeout: 10_000 }); return await readFile(file); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

/** 1ポイントが何ピクセルか。横に付いた小さなウィンドウ（エミュレーターの操作ボタンなど）も一緒に写り、画像の幅が広がるので、幅では求めない */
export const pixelRatio = (img: { height: number }, bounds: Rect) => Math.max(1, Math.round(img.height / bounds.height));
/** 目印の色（赤紫）だけでできた長方形を探します。画面の色の設定で少しずれるので、幅を持たせます。 */
export function findMarker(img: Bitmap, aspect: number): Rect | null {
  const cols = new Uint32Array(img.width), rows = new Uint32Array(img.height);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const [r, g, b] = img.at(x, y);
    if (r > 180 && b > 180 && g < 110) { cols[x]++; rows[y]++; }
  }
  // 離れた場所にある似た色の点に引っ張られないように、最も多い行・列の半分以上ある範囲だけを見る
  const span = (counts: Uint32Array) => { const max = counts.reduce((a, b) => Math.max(a, b), 0); const on = (n: number) => max > 0 && n >= max / 2; const start = counts.findIndex(on); return [start, counts.findLastIndex(on) - start + 1, max]; };
  const [x, width, tall] = span(cols), [y, height, wide] = span(rows);
  if (width < 20 || height < 20 || wide < width * 0.97 || tall < height * 0.97 || Math.abs(width / height / aspect - 1) > 0.03) return null;
  return { x, y, width, height };
}
