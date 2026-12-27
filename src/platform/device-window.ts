import type { Rect } from '../types.js';
import { AbortError, delay } from '../core/errors.js';
import { captureWindow, findMarker, listWindows, lockedError, pixelRatio, screenLocked, WindowTracker, type MacWindow } from './mac.js';

const fits = (m: { x: number; y: number; scale: number; width: number; height: number }, [w, h]: number[]) => m.x > -3 && m.y > -3 && m.x + w * m.scale < m.width + 3 && m.y + h * m.scale < m.height + 3;
/** シミュレーターやエミュレーターを映すウィンドウ。目印を撮影して、端末の中の位置を Mac の画面の位置に直します。 */
export class DeviceWindow {
  private tracker?: WindowTracker;
  /** ウィンドウの左上を基準にした、端末の画面の位置と縮尺 */
  private map?: { x: number; y: number; scale: number; width: number; height: number };
  constructor(private mine: (w: MacWindow) => boolean, private name: string, private hints: string[] = []) {}

  get ready() { const b = this.tracker?.bounds, m = this.map; return !!b && !!m && b.width === m.width && b.height === m.height; }
  /** 出ている目印の大きさと、端末の画面の左上からの位置を受け取ります。撮るたびに読み直します。 */
  async calibrate(marker: () => Promise<Rect & { /** 端末の画面全体の大きさ */ screen?: number[] }>) {
    for (let i = 0; i < 30; i++) {
      await delay(300);
      const mark = await marker();
      // 手前にあるウィンドウから順に並んでいる
      for (const w of (await listWindows()).filter((x) => this.mine(x) && x.bounds.width > 100)) {
        const img = await captureWindow(w.id).catch(() => null); if (!img) continue;
        const first = findMarker(img, mark.width / mark.height); if (!first) continue;
        // 起動の直後は、ウィンドウの大きさが後から変わり、目印も開く動きの途中で映る。2回続けて同じになるまで確定しない
        await delay(700);
        const later = (await listWindows()).find((x) => x.id === w.id)?.bounds;
        if (later?.width !== w.bounds.width || later.height !== w.bounds.height) break;
        const again = await captureWindow(w.id).catch(() => null); const m = again && findMarker(again, mark.width / mark.height);
        if (!m || !(['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(m[k] - first[k]) <= 1)) break;
        const px = pixelRatio(img, w.bounds); const scale = (m.width / mark.width + m.height / mark.height) / 2 / px;
        const map = { x: m.x / px - mark.x * scale, y: m.y / px - mark.y * scale, scale, width: w.bounds.width, height: w.bounds.height };
        // 端末の画面がウィンドウからはみ出すなら、求め方が間違っている。誤った場所を指さない
        if (mark.screen && !fits(map, mark.screen)) break;
        this.map = map;
        if (this.tracker?.window.id !== w.id) { this.tracker?.stop(); this.tracker = new WindowTracker(w); }
        this.tracker.bounds = later;
        return;
      }
    }
    if (await screenLocked()) throw lockedError(this.hints);
    throw new AbortError(`${this.name}のウィンドウの位置を求められませんでした`, ['ウィンドウが、最小化されずに画面に出ているかを確かめてください', ...this.hints], 'preflight');
  }
  toScreen(r: Rect): Rect | null {
    // 大きさが変わると縮尺が分からない。誤った場所を指すより、出さない
    if (!this.ready) return null;
    const b = this.tracker!.bounds!, m = this.map!;
    return { x: b.x + m.x + r.x * m.scale, y: b.y + m.y + r.y * m.scale, width: r.width * m.scale, height: r.height * m.scale };
  }
  stop() { this.tracker?.stop(); }
}
