import type { Rect, TargetKind } from '../types.js';
import { AbortError, BusyError, CheckError, StopError, delay } from '../core/errors.js';
import type { AppStart, Found, Surface, SurfaceTarget } from './surface.js';
import { findInTree, openArea, showsInTree, textOf, within, type TreeFound, type UiNode } from './tree.js';

type Point = { x: number; y: number };
/** ウェブではない画面に共通の部分。部品の木を読み、共通の決まりで対象を探します。 */
export abstract class NativeSurface implements Surface {
  abstract readonly view: TargetKind;
  readonly isolated: boolean = true;
  protected options!: AppStart;
  private start = '/';

  /** 手前の画面から順に並んだ、部品の木 */
  protected abstract tree(): Promise<UiNode[]>;
  /** from から to へ、指かホイールで中身を動かします */
  protected abstract scroll(from: Point, to: Point): Promise<void>;
  /** アプリを起動し、始めの画面を開きます。保存したデータは消しません */
  protected abstract startApp(start: string): Promise<void>;
  abstract preflight(): Promise<void>;
  abstract launch(options: AppStart): Promise<void>;
  abstract verifyIsolation(): Promise<void>;
  abstract halt(): Promise<void>;
  abstract open(url: string): Promise<void>;
  abstract tap(point: Point, signal?: AbortSignal, found?: Found): Promise<void>;
  abstract type(text: string): Promise<void>;
  abstract clearFocused(found?: Found): Promise<void>;
  abstract toScreen(rect: Rect, found?: Found): Promise<Rect | null>;
  abstract screenshot(): Promise<Buffer>;
  abstract clearOwnData(): Promise<void>;
  abstract alive(): Promise<boolean>;
  abstract close(): Promise<void>;

  /** 画面が切り替わる一瞬は、何も読めないことがある。続いたときだけ、アプリが手前にないとみなす */
  protected async inFront(read: () => Promise<UiNode[]>): Promise<UiNode[]> {
    for (let i = 0; ; i++) { const roots = await read(); if (roots.some((r) => r.role !== 'keyboard')) return roots; if (i >= 8) throw new BusyError('アプリが手前にありません（終了したか、ほかのアプリに切り替わりました）'); await delay(150); }
  }
  async begin(start: string) {
    this.start = start; await this.startApp(start);
    const until = Date.now() + 30_000;
    // 起動の途中は、まだ部品がない
    while (!(await this.tree().catch(() => [])).some((r) => r.children.length)) { if (Date.now() > until) throw new AbortError('アプリを起動しましたが、画面が出てきませんでした', ['アプリを手で起動して、最初の画面が出るかを確かめてください']); await delay(200); }
    // 開くときの動きの途中は、部品の位置がずれている。落ち着くまで待つ（動き続ける画面もあるので、待ちすぎない）
    const shape = async () => { const out: string[] = []; const go = (n: UiNode) => { out.push(n.rect.join()); n.children.forEach(go); }; (await this.tree().catch(() => [])).forEach(go); return out.join('|'); };
    for (let last = '', same = 0, end = Date.now() + 4000; same < 2 && Date.now() < end; await delay(150)) { const now = await shape(); same = now && now === last ? same + 1 : 0; last = now; }
  }
  async restart() { await this.leave(); await this.halt(); await this.begin(this.start); }
  /** 人が閉じるときと同じ手順を踏む。いきなり強制終了すると、アプリ（特に WebView）が保存を書き終える前に落ちる */
  protected async leave() {}
  async find(target: SurfaceTarget): Promise<TreeFound[]> { return findInTree(await this.tree(), target); }
  async shows(texts: string[]) { try { return showsInTree(await this.tree(), texts); } catch { return true; } }

  /** 画面の大きさに対する割合だけ、中身を下（または右）へ送ります */
  private async slide(share: number, sideways = false) {
    const [x, y, w, h] = openArea(await this.tree()); const cx = x + w / 2, cy = y + h / 2, d = (sideways ? w : h) * Math.max(-0.5, Math.min(0.5, share)) / 2;
    await this.scroll(sideways ? { x: cx + d, y: cy } : { x: cx, y: cy + d }, sideways ? { x: cx - d, y: cy } : { x: cx, y: cy - d }); await delay(250);
  }
  async reveal(target: SurfaceTarget) {
    for (let i = 0, last = '', stuck = 0; i < 15; i++) {
      const roots = await this.tree(); const [f] = findInTree(roots, target); if (!f || (f.inView && !f.coveredBy)) return;
      const now = JSON.stringify(f.rect); stuck = now === last ? stuck + 1 : 0; last = now; if (stuck > 1) return; // これ以上は送れない
      const [x, y, w, h] = openArea(roots); const { rect } = f;
      const down = (rect.y + rect.height / 2 - (y + h / 2)) / h, right = (rect.x + rect.width / 2 - (x + w / 2)) / w;
      // iOS は、小さい文字の入力欄を選ぶと画面を拡大するので、横にもはみ出す
      if ((f.coveredBy || !within(rect.y, rect.height, y, h)) && Math.abs(down) >= 0.03) await this.slide(down);
      else if (!within(rect.x, rect.width, x, w) && Math.abs(right) >= 0.03) await this.slide(right, true);
      else return;
    }
  }
  /** 長い一覧などで、近づくまで部品として現れないものを、下へ、次に上へ送りながら探します */
  async seek(target: SurfaceTarget) {
    for (const share of [0.5, -0.5]) for (let i = 0, last = ''; i < 40; i++) {
      const roots = await this.tree(); if (findInTree(roots, target).length) return;
      const now = roots.map(textOf).join('\n') + roots.map((r) => JSON.stringify(r.children.map((c) => c.rect))).join(); if (now === last) break; last = now;
      await this.slide(share);
    }
  }
  /** 押すと出てくる選択肢から選びます */
  async select(target: SurfaceTarget, label: string) {
    const [f] = await this.find(target); if (!f) throw new CheckError('選択欄が見つかりません');
    await this.tap({ x: f.rect.x + f.rect.width / 2, y: f.rect.y + f.rect.height / 2 }, undefined, f);
    for (let i = 0; i < 25; i++) {
      await delay(200);
      const hit = (await this.find({ any: label })).filter((o) => !o.coveredBy && !o.disabled && JSON.stringify(o.rect) !== JSON.stringify(f.rect));
      if (hit.length) { const { rect } = hit.at(-1)!; return this.tap({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, undefined, hit.at(-1)); }
      if (await this.pickWheel(label)) return;
    }
    throw new CheckError(`選択肢「${label}」がないか、選べません`);
  }
  protected async pickWheel(_label: string) { return false; }
  protected notYet(signal?: AbortSignal) { if (signal?.aborted) throw new StopError(); }
  async back(): Promise<void> { throw new CheckError('この実行先には「戻る」がありません。画面にある戻るボタンを t.tap で押してください'); }
  async reload(): Promise<void> { throw new CheckError('この実行先には「読み込み直す」がありません。アプリを開き直すには t.restart を使ってください'); }
  async recalibrate() {}
  async settle() {}
}
