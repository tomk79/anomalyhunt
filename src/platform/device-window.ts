import type { Rect } from '../types.js';
import { fitInto, within } from '../core/area.js';
import { AbortError, delay, messageOf } from '../core/errors.js';
import { findMarker, pixelRatio } from './bitmap.js';
import { captureWindow, inPixels, listWindows, lockedError, nativeArea, openHelper, screenLocked, screenRects, track, type Area, type DesktopWindow, type Tracker } from './desktop.js';

const fits = (m: { x: number; y: number; scale: number; width: number; height: number }, [w, h]: number[]) => m.x > -3 && m.y > -3 && m.x + w * m.scale < m.width + 3 && m.y + h * m.scale < m.height + 3;
/** Device Hub のウィンドウは、触らなくても、幅が1ピクセルだけ行き来し続けることがある。縮尺は変わらないので、同じ大きさとみなす */
export const sameSize = (a: { width: number; height: number }, b: { width: number; height: number }) => Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;

/** シミュレーターやエミュレーターを映すウィンドウ。目印を撮影して、端末の中の位置を、パソコンの画面の位置に直します。 */
export class DeviceWindow {
  private tracker?: Tracker;
  /** ウィンドウの左上を基準にした、端末の画面の位置と縮尺 */
  private map?: { x: number; y: number; scale: number; width: number; height: number };
  /** dir は、ウィンドウを動かす操作役を置くプロジェクトのフォルダ */
  constructor(private mine: (w: DesktopWindow) => boolean, private name: string, private dir: string, private hints: string[] = []) {}

  get ready() { const b = this.tracker?.bounds, m = this.map; return !!b && !!m && sameSize(b, m); }
  /**
   * 出ている目印の大きさと、端末の画面の左上からの位置を受け取ります。撮るたびに読み直します。
   * ウィンドウが作業領域（area）からはみ出していれば、中へ動かします。撮影は画面の外の部分も写すので、確かめないと、見えないまま進んでしまうためです。
   */
  async calibrate(marker: () => Promise<Rect & { /** 端末の画面全体の大きさ */ screen?: number[] }>, wanted?: Area) {
    const area = wanted && nativeArea(wanted);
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
        if (!later || !sameSize(later, w.bounds)) break;
        const again = await captureWindow(w.id).catch(() => null); const m = again && findMarker(again, mark.width / mark.height);
        if (!m || !(['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(m[k] - first[k]) <= 1)) break;
        const px = pixelRatio(img, w.bounds); const scale = (m.width / mark.width + m.height / mark.height) / 2 / px;
        const map = { x: m.x / px - mark.x * scale, y: m.y / px - mark.y * scale, scale, width: w.bounds.width, height: w.bounds.height };
        // 端末の画面がウィンドウからはみ出すなら、求め方が間違っている。誤った場所を指さない
        if (mark.screen && !fits(map, mark.screen)) break;
        // 位置と縮尺は、ウィンドウの左上が基準なので、動かしても変わらない
        const moved = await this.bringInto(w, later, area);
        // 動かす準備の間に、大きさが変わった。求めた縮尺は使えないので、撮り直す
        if (!sameSize(moved, map)) break;
        this.map = map;
        if (this.tracker?.window.id !== w.id) { this.tracker?.stop(); this.tracker = track(w); }
        this.tracker.bounds = moved;
        return;
      }
    }
    if (await screenLocked()) throw lockedError(this.hints);
    throw new AbortError(`${this.name}のウィンドウの位置を求められませんでした`, ['ウィンドウが、最小化されずに画面に出ているかを確かめてください', ...this.hints], 'preflight');
  }
  /** 位置合わせの済んだウィンドウが、項目の間に動かされて、作業領域からはみ出していないかを確かめます。はみ出していれば、calibrate と同じく動かします。動かす間に大きさが変わると ready でなくなるので、呼んだ側で calibrate し直します */
  async keepIn(wanted?: Area) {
    const area = wanted && nativeArea(wanted);
    const t = this.tracker; if (!t || !this.ready) return;
    // 追っている位置は、少し前のもの。始める直前に動かされたかもしれないので、読み直す
    const b = (await listWindows()).find((x) => x.id === t.window.id)?.bounds ?? null; t.bounds = b; if (!b) return; // 見えなくなっていれば ready でなくなり、呼んだ側が calibrate し直す
    if (this.ready) t.bounds = await this.bringInto(t.window, b, area);
  }
  /**
   * 作業領域からはみ出していれば、大きさを変えずに、いちばん近い収まる位置へ動かします。動かせなければ、理由と直し方を伝えて中止します。
   * 操作パネルのない画面（副画面）に全部見えているときは、動かしません。作業領域より大きいときは、動かしても見えないので、小さくするように伝えて中止します。
   */
  private async bringInto(w: Pick<DesktopWindow, 'id'>, now: Rect, area?: Rect): Promise<Rect> {
    if (!area || within(now, area)) return now;
    const screens = await screenRects().catch(() => []), mid = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
    const others = screens.filter((s) => !within({ ...mid, width: 0, height: 0 }, s));
    const seen = (b: Rect) => within(b, area) || others.some((s) => within(b, s));
    if (seen(now)) return now;
    const fitsIn = (b: Rect) => b.width <= area.width + 1 && b.height <= area.height + 1;
    const tooBig = (b: Rect) => new AbortError(`${this.name}のウィンドウが大きく、画面の見える範囲（操作パネルの左側）に収まりません`, [`ウィンドウを小さくしてから（全画面表示なら戻してから）、もう一度始めてください。いまは ${Math.round(b.width)}×${Math.round(b.height)}、収まるのは ${Math.floor(area.width)}×${Math.floor(area.height)} までです`, ...this.hints], 'preflight');
    if (!fitsIn(now)) throw tooBig(now);
    const stuck = (hints: string[]) => new AbortError(`${this.name}のウィンドウが、画面の見える範囲（操作パネルの左側）からはみ出しています`, ['ウィンドウを手で、操作パネルの左側に収まる位置へ動かしてから、もう一度始めてください', ...hints, ...this.hints], 'preflight');
    const helper = await openHelper(this.dir, `${this.name}のウィンドウを、見える位置へ動かすため`).catch((e) => { throw stuck(e instanceof AbortError ? [e.message, ...e.hints] : [messageOf(e)]); });
    const find = async () => (await listWindows()).find((x) => x.id === w.id), read = async () => (await find())?.bounds;
    try {
      // 操作役を初めてビルドする間に、ウィンドウが動いたり、題名が変わったりしたかもしれない。いまの位置と題名で探す
      const cur = await find(); if (!cur) throw new Error('ウィンドウが見えなくなりました'); const from = cur.bounds;
      if (seen(from)) return from; if (!fitsIn(from)) throw tooBig(from);
      const to = fitInto(from, area)!;
      await helper.call('move', { pid: cur.pid, title: cur.title, from: [from.x, from.y, from.width, from.height], x: to.x, y: to.y });
    } catch (e) { throw e instanceof AbortError ? e : stuck([`自動では動かせませんでした（${messageOf(e)}）`]); }
    finally { helper.close(); }
    // 一覧に新しい位置が出るまで、少しかかることがある。画面の端などで、OS が押し戻すこともある
    for (let i = 0; i < 10; i++) { const after = await read(); if (after && within(after, area)) return after; await delay(100); }
    throw stuck(['自動で動かしましたが、収まる位置に置けませんでした']);
  }
  toScreen(r: Rect): Rect | null {
    // 大きさが変わると縮尺が分からない。誤った場所を指すより、出さない
    if (!this.ready) return null;
    const b = this.tracker!.bounds!, m = this.map!;
    return inPixels({ x: b.x + m.x + r.x * m.scale, y: b.y + m.y + r.y * m.scale, width: r.width * m.scale, height: r.height * m.scale });
  }
  stop() { this.tracker?.stop(); }
}
