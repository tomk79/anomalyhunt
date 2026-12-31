import type { LaunchOptions, Rect, TargetKind } from '../types.js';
import { AbortError, BusyError, CheckError, StopError, delay } from '../core/errors.js';
import type { AppStart, Found, Point, Step, Surface, SurfaceTarget } from './surface.js';
import { clearStart, findInTree, openArea, overlap, showsInTree, signature, solid, within, type TreeFound, type UiNode } from './tree.js';

/** スクロールのさせ方の候補。area を送って、aim をその中に入れる。bring は、aim が何番目の区画か */
type Way = { area: UiNode['rect']; aim: UiNode['rect']; avoid?: UiNode['rect']; bring?: number };
/** ウェブではない画面に共通の部分。部品の木を読み、共通の決まりで対象を探します。 */
export abstract class NativeSurface implements Surface {
  abstract readonly view: TargetKind;
  readonly isolated: boolean = true;
  protected options!: AppStart;
  private start = '/';
  /** 項目ごとの起動の条件 */
  protected launchOptions?: LaunchOptions;
  /** アプリへ渡す環境変数 */
  protected envFor(own?: Record<string, string>, base: NodeJS.ProcessEnv = {}): Record<string, string> { return Object.fromEntries(Object.entries({ ...base, ...this.options.env, ...own, ...this.launchOptions?.env, ANOMALYHUNT: '1' }).filter((e): e is [string, string] => e[1] !== undefined)); }

  /** 手前の画面から順に並んだ、部品の木 */
  protected abstract tree(): Promise<UiNode[]>;
  /** from から to へ、指かホイールで中身を動かします */
  protected abstract scroll(from: Point, to: Point): Promise<void>;
  /** アプリを起動し、始めの画面を開きます。保存したデータは消しません */
  protected abstract startApp(start: string): Promise<void>;
  abstract preflight(headless?: boolean): Promise<void>;
  abstract launch(options: AppStart): Promise<void>;
  abstract verifyIsolation(): Promise<void>;
  abstract halt(): Promise<void>;
  abstract open(url: string): Promise<void>;
  abstract tap(point: Point, signal?: AbortSignal, found?: Found): Promise<void>;
  abstract type(text: string): Promise<void>;
  abstract clearFocused(found?: Found, next?: string): Promise<void>;
  abstract toScreen(rect: Rect, found?: Found): Promise<Rect | null>;
  abstract screenshot(): Promise<Buffer>;
  abstract clearOwnData(): Promise<void>;
  abstract alive(): Promise<boolean>;
  abstract close(): Promise<string | void>;

  /** 画面が切り替わる一瞬は、何も読めないことがある。続いたときだけ、アプリが手前にないとみなす */
  protected async inFront(read: () => Promise<UiNode[]>): Promise<UiNode[]> {
    for (let i = 0; ; i++) { const roots = await read(); if (roots.some((r) => r.role !== 'keyboard')) return roots; if (i >= 8) throw new BusyError('アプリが手前にありません（終了したか、ほかのアプリに切り替わりました）'); await delay(150); }
  }
  async begin(start: string, launch?: LaunchOptions) {
    this.start = start; this.launchOptions = launch; await this.startApp(start);
    const until = Date.now() + 30_000;
    // 起動の途中は、まだ部品がない
    while (!(await this.tree().catch(() => [])).some((r) => r.children.length)) { if (Date.now() > until) throw new AbortError('アプリを起動しましたが、画面が出てきませんでした', ['アプリを手で起動して、最初の画面が出るかを確かめてください']); await delay(200); }
    // 開くときの動きの途中は、部品の位置がずれている。落ち着くまで待つ（動き続ける画面もあるので、待ちすぎない）
    const shape = async () => { const out: string[] = []; const go = (n: UiNode) => { out.push(n.rect.join()); n.children.forEach(go); }; (await this.tree().catch(() => [])).forEach(go); return out.join('|'); };
    for (let last = '', same = 0, end = Date.now() + 4000; same < 2 && Date.now() < end; await delay(150)) { const now = await shape(); same = now && now === last ? same + 1 : 0; last = now; }
  }
  async restart() { await this.leave(); await this.halt(); await this.begin(this.start, this.launchOptions); }
  /** 人が閉じるときと同じ手順を踏む。いきなり強制終了すると、アプリ（特に WebView）が保存を書き終える前に落ちる */
  protected async leave() {}
  async find(target: SurfaceTarget): Promise<TreeFound[]> { return this.seen(findInTree(await this.tree(), target)); }
  async shows(texts: string[]) { try { return showsInTree(await this.tree(), texts); } catch { return true; } }

  /** 画面の大きさに対する割合だけ、中身を下（または右）へ送ります。対象があれば、その列（または行）から送ります。中だけが動く一覧や、横に並んだ区画があるためです。
   * 直前に一時停止されたら、送らずに false を返します。読んであった位置が、もう正しいとは限らないためです */
  private async slide(roots: UiNode[], share: number, step?: Step, { sideways = false, target, area = openArea(roots), avoid }: { sideways?: boolean; target?: UiNode['rect']; /** 送る区画。省くと画面全体 */ area?: UiNode['rect']; avoid?: UiNode['rect'] } = {}) {
    const [x, y, w, h] = area; let travel = -(sideways ? w : h) * Math.max(-0.5, Math.min(0.5, share));
    const cx = target && target[0] + target[2] / 2, cy = target && target[1] + target[3] / 2;
    const row = () => [...(cy && cy > y && cy < y + h ? [cy] : []), ...[0.5, 0.25, 0.75, 0.1, 0.9].map((k) => y + h * k)].find((at, _i, all) => !avoid || at < avoid[1] || at > avoid[1] + avoid[3] || all.every((a) => a >= avoid[1] && a <= avoid[1] + avoid[3]))!;
    const start = (d: number) => clearStart(roots, area, d, cx, avoid);
    // 避けたい区画の外から始められないときは、送る幅を縮める
    if (avoid && !sideways) travel = [1, 0.5, 0.25].map((k) => travel * k).find((d) => { const p = start(d); return p.x < avoid[0] || p.x > avoid[0] + avoid[2] || p.y < avoid[1] || p.y > avoid[1] + avoid[3]; }) ?? travel;
    const from = sideways ? { x: x + w / 2 - travel / 2, y: row() } : start(travel);
    if (await step?.()) return false; await this.scroll(from, sideways ? { x: from.x + travel, y: from.y } : { x: from.x, y: from.y + travel }); await delay(250); return true;
  }
  async reveal(target: SurfaceTarget, step?: Step) {
    const failed = new Set<number>();
    for (let i = 0, last = '', stuck = 0, tried: number | undefined; i < 30; i++) {
      await step?.(); const roots = await this.tree(); const [f] = await this.seen(findInTree(roots, target)); if (!f || (f.inView && !f.coveredBy)) return;
      const now = JSON.stringify(f.rect); stuck = now === last ? stuck + 1 : 0; last = now; if (stuck && tried !== undefined) { failed.add(tried); stuck = 0; }
      // 区画が入れ子なら、どれを送れば見えるかは、末尾まで送ってあるかどうかで変わる。順に試し、動かなければ次へ移る
      const rect: UiNode['rect'] = [f.rect.x, f.rect.y, f.rect.width, f.rect.height]; const first: Way[] = [], then: Way[] = []; let area: UiNode['rect'] | undefined = openArea(roots);
      for (const [k, c] of f.clips.entries()) {
        const both = overlap(area, c);
        // 区画そのものが切れていれば、先にそれを入れる。画面より大きい区画は、半分が見えていればよい
        const cut = (n: 2 | 3) => !both || both[n] < Math.min(c[n], area![n]) * (c[n] <= area![n] ? 0.98 : 0.5);
        if ((cut(2) || cut(3)) && !failed.has(k)) first.push({ area, aim: c, avoid: c, bring: k });
        then.unshift({ area, aim: rect, avoid: c }); area = both; if (!area) break;
      }
      if (area) then.unshift({ area, aim: rect });
      const ways = [...first, ...then].flatMap((v) => { const to = this.toward(v, !!f.coveredBy); return to ? [{ ...v, ...to }] : []; });
      if (!ways.length || stuck > Math.max(1, then.length)) return; // これ以上は送れない
      const v = ways[0].bring !== undefined ? ways[0] : ways[Math.min(stuck, ways.length - 1)]; tried = v.bring;
      if (!await this.slide(roots, v.share, step, { sideways: v.sideways, target: v.aim, area: v.area, avoid: v.avoid })) { last = ''; tried = undefined; }
    }
  }
  /** aim を area に入れるために送る、向きと割合。もう入っていれば undefined */
  private toward({ area: [x, y, w, h], aim: [l, t, ww, hh] }: Way, covered: boolean) {
    const down = (t + hh / 2 - (y + h / 2)) / h, right = (l + ww / 2 - (x + w / 2)) / w;
    if ((covered || !within(t, hh, y, h)) && Math.abs(down) >= 0.03) return { share: down, sideways: false };
    // iOS は、小さい文字の入力欄を選ぶと画面を拡大するので、横にもはみ出す
    return !within(l, ww, x, w) && Math.abs(right) >= 0.03 ? { share: right, sideways: true } : undefined;
  }
  /** 部品の木だけでは分からない見え方を、実行先ごとに補います */
  protected async seen(found: TreeFound[]): Promise<TreeFound[]> { return found; }
  /** 画面にある、横に送れる一覧の中を探します。なければ、元の位置に戻します。途中で一時停止されたら、画面が変わりうるので「やり直し」を返します */
  private async sweep(target: SurfaceTarget, roots: UiNode[], swept: Set<string>, step?: Step): Promise<'あった' | 'ない' | 'やり直し'> {
    const lists = (rs: UiNode[]) => { const [, y, , h] = openArea(rs); const out: UiNode[] = []; const go = (n: UiNode) => { if (n.sideways && solid(n) && n.rect[1] >= y && n.rect[1] + n.rect[3] <= y + h) out.push(n); n.children.forEach(go); }; rs.forEach(go); return out; };
    // 縦の位置は変わるので、それを除いた中身で、探し終えた一覧を見分ける
    const idOf = (n: UiNode) => signature([n]).replaceAll(/\[(-?[\d.]+),-?[\d.]+,/g, '[$1,');
    for (const { rect: [l, t] } of lists(roots)) {
      const here = async () => { const rs = await this.tree(); return { found: findInTree(rs, target).length > 0, list: lists(rs).find((n) => Math.abs(n.rect[1] - t) < 3 && Math.abs(n.rect[0] - l) < 3) }; };
      const first = (await here()).list; if (!first || swept.has(idOf(first))) continue; let end: UiNode | undefined = first;
      for (const [a, b] of [[0.8, 0.2], [0.2, 0.8]]) for (let i = 0, last = ''; end && i < 40; i++) {
        const { found, list } = await here(); if (found) return 'あった'; end = list; if (!list) break; const now = signature([list]); if (now === last) break; last = now;
        if (await step?.()) return 'やり直し';
        // キーボードが出るなどして、途中で大きさが変わることがある
        const [x, y, w, h] = list.rect; await this.scroll({ x: x + w * a, y: y + h / 2 }, { x: x + w * b, y: y + h / 2 }); await delay(250);
      }
      // 途中で見失った一覧は、探し終えたことにしない
      if (end) { swept.add(idOf(first)); swept.add(idOf(end)); }
    }
    return 'ない';
  }
  /** 長い一覧などで、近づくまで部品として現れないものを、下へ、次に上へ送りながら探します */
  async seek(target: SurfaceTarget, step?: Step) {
    const swept = new Set<string>();
    for (const share of [0.5, -0.5]) for (let i = 0, last = ''; i < 40; i++) {
      let roots = await this.tree(); if (findInTree(roots, target).length) return;
      const side = await this.sweep(target, roots, swept, step); if (side === 'あった') return; if (side === 'やり直し') { last = ''; i--; continue; }
      roots = await this.tree(); const now = signature(roots); if (now === last) break; last = now;
      if (!await this.slide(roots, share, step)) { last = ''; i--; }
    }
  }
  /** 押すと出てくる選択肢から選びます */
  async select(target: SurfaceTarget, label: string, step?: Step) {
    const [f] = await this.find(target); if (!f) throw new CheckError('選択欄が見つかりません');
    await this.tap({ x: f.rect.x + f.rect.width / 2, y: f.rect.y + f.rect.height / 2 }, undefined, f);
    for (let i = 0, revealed = false; i < 25; i++) {
      await delay(200); await step?.();
      const hit = (await this.find({ any: label })).filter((o) => !o.coveredBy && !o.disabled && JSON.stringify(o.rect) !== JSON.stringify(f.rect)
        // 一覧が出る前に、名前の一部だけが同じ、ほかの部品を押さない
        && (i >= 8 || this.named(o, label)));
      if (hit.length && !hit.at(-1)!.inView) { if (!revealed) { revealed = true; await this.reveal({ any: label }, step); } continue; }
      if (hit.length) { if (await step?.()) continue; const { rect } = hit.at(-1)!; return this.tap({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, undefined, hit.at(-1)); }
      if (await this.pickWheel(label)) return;
    }
    throw new CheckError(`選択肢「${label}」がないか、選べません`);
  }
  protected async pickWheel(_label: string) { return false; }
  /** 名前か文字の全体が同じか */
  private named(f: Found, label: string) { const n = (f as TreeFound).node; return !n || [n.name, n.text, n.label, n.value].some((x) => x?.trim() === label.trim()); }
  protected notYet(signal?: AbortSignal) { if (signal?.aborted) throw new StopError(); }
  async back(): Promise<void> { throw new CheckError('この実行先には「戻る」がありません。画面にある戻るボタンを t.tap で押してください'); }
  async reload(): Promise<void> { throw new CheckError('この実行先には「読み込み直す」がありません。アプリを開き直すには t.restart を使ってください'); }
  /** いまカーソルのある入力欄 */
  async focused() {
    let hit: UiNode | undefined; const go = (n: UiNode) => { if (n.focused && ['textbox', 'searchbox', 'combobox'].includes(n.role)) hit = n; n.children.forEach(go); };
    (await this.tree()).forEach(go); return hit ? { secret: !!hit.secret } : null;
  }
  async setArea(area: Rect, shared: boolean) { this.options = { ...this.options, area, shared }; }
  async recalibrate() {}
  async settle() {}
}
