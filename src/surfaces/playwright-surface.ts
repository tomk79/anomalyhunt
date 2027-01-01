import type { BrowserContext, CDPSession, Dialog, ElementHandle, Frame, Page, Request, Route as Held } from 'playwright-core';
import type { Rect, Route } from '../types.js';
import { BusyError, CheckError, StopError, delay, messageOf } from '../core/errors.js';
import { lifted, offsetIn, pick, split } from './frames.js';
import { inPage } from './in-page.js';
import type { Found, Point } from './surface.js';
import { WebSurface } from './web-surface.js';

/** 決めておいた答えで閉じる前に、人がダイアログを見られるようにする間 */
const DIALOG_MS = 800;
/** 項目の終わりに、差し替えた通信の応答を待つ時間 */
const ANSWER_MS = 1000;
/** 文の中の URL から、? や # より後ろと、認証の情報を除く。トークンなどが入ることがある */
export const plainUrls = (text: string) => text.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s"<>]+/gi, (x) => URL.canParse(x) ? x.replace(/[?#].*/, '').replace(/\/\/[^/]*@/, '//') : x.replace(/:\/\/.*/, '://…'));
/** ページの切り替え中で、答えられなかったことを示すエラー */
const moving = (e: unknown) => /context was destroyed|Cannot find context|has been closed|Frame was detached/.test(messageOf(e));
/** 「閉じる」を押したときなど、送った操作でウィンドウが閉じると、効いたという返事だけが届かないことがある。送る前から閉じていたら、失敗のままにする */
export async function mayClose(page: Pick<Page, 'isClosed'>, act: () => Promise<unknown>) {
  const before = page.isClosed(); try { await act(); } catch (e) { if (before || !page.isClosed() || !/has been closed/.test(messageOf(e))) throw e; }
}

/** Playwright で動かす画面（Chrome と Electron）に共通の部分。マウスの動き、iframe、ページのダイアログ、ファイルの受け渡し */
export abstract class PlaywrightSurface extends WebSurface {
  /** いま操作するページ */
  protected abstract page(): Promise<Page>;
  /** 指で操作する画面か */
  protected get touch(): boolean { return false; }
  protected unsupported?: string;
  private answers: (boolean | string)[] = [];
  dialogTexts: string[] = [];
  private sessions = new WeakMap<Page, Promise<CDPSession>>();

  /** ウィンドウの位置が分からない画面（XWayland のない Wayland）か */
  protected adrift = false; private marked?: Page;
  /** 画面に枠を重ねられないので、ページの上に描く。ページの中身は変えず、ブラウザの開発者向けの機能を使う */
  async highlight(r: Rect | null) {
    if (!this.adrift && !this.marked) return;
    const page = r ? await this.page() : this.marked; if (!page || page.isClosed()) { this.marked = undefined; return; } const cdp = await this.session(page);
    if (!r) { this.marked = undefined; await cdp.send('Overlay.hideHighlight'); await cdp.send('Overlay.disable'); return; }
    if (this.marked !== page) { await cdp.send('DOM.enable'); await cdp.send('Overlay.enable'); this.marked = page; }
    const pad = 6; await cdp.send('Overlay.highlightRect', { x: Math.max(0, Math.round(r.x) - pad), y: Math.max(0, Math.round(r.y) - pad), width: Math.round(r.width) + pad * 2, height: Math.round(r.height) + pad * 2, color: { r: 255, g: 212, b: 0, a: 0.12 }, outlineColor: { r: 200, g: 120, b: 0, a: 1 } });
  }

  protected session(page: Page) { let s = this.sessions.get(page); if (!s) this.sessions.set(page, s = page.context().newCDPSession(page)); return s; }
  protected guard() { if (this.unsupported) { const m = this.unsupported; this.unsupported = undefined; throw new CheckError(m); } }

  // ---- ページのダイアログ（alert・confirm・prompt）
  protected watchDialogs(p: Page) {
    p.on('dialog', (d) => {
      if (d.type() === 'beforeunload') return void d.accept().catch(() => {});
      const answer = this.answers.shift();
      if (answer === undefined) { this.unsupported = `画面の中のダイアログ（${d.type()}）「${d.message()}」が開きました（答えが決まっていないため、閉じました。先に t.answerDialog で答えを決めてください）`; return void this.closeDialog(d, false).catch(() => {}); }
      this.dialogTexts.push(d.message());
      void delay(DIALOG_MS).then(() => this.closeDialog(d, answer)).catch(() => {});
    });
  }
  protected async closeDialog(d: Dialog, answer: boolean | string) { if (answer === false) await d.dismiss(); else await d.accept(typeof answer === 'string' ? answer : undefined); }
  answerDialog(answer: boolean | string) { this.answers.push(answer); }
  /** 前の項目から残ったものを忘れます。遅れて終わる応答の処理が、次の項目を失敗させないように、回も改めます */
  protected forgetDialogs() { this.round = {}; this.unsupported = undefined; this.answers = []; this.dialogTexts = []; }
  async settle() {
    // 応答を作っている途中なら、つまずきに気づけるように少し待つ。読み込み中の表示を確かめるために、わざと返さないものもあるので、残っていても失敗にはしない
    if (this.answering.size) await Promise.race([Promise.allSettled([...this.answering]), delay(ANSWER_MS)]);
    const left = this.answers.length; this.answers = []; this.dialogTexts = []; this.guard();
    if (left) throw new CheckError(`t.answerDialog で答えを決めたダイアログが、${left} 個開きませんでした`);
  }

  // ---- ページの中で動かす関数と、iframe
  private async run(frame: Frame, args: Parameters<typeof inPage>) { return frame.evaluate(`(${inPage})(...${JSON.stringify(args)})`).catch((e) => { throw moving(e) ? new BusyError() : e; }) as Promise<any>; }
  protected async runInPage(args: Parameters<typeof inPage>) {
    this.guard(); const page = await this.page(); const [op, target, arg] = args;
    if (['clearFocused', 'focused', 'paste'].includes(op)) return this.run(await this.activeFrame(page), args);
    const { names, rest } = split(target); if (!names) return this.run(page.mainFrame(), args);
    const at = await this.enter(page, names); if (!at) return op === 'find' ? [] : op === 'select' ? 'not-select' : false;
    const out = await this.run(at.at(-1)!.frame, [op, rest, arg]);
    return op === 'find' ? Promise.all((out as Found[]).map((f) => this.lift(f, at))) : out;
  }
  /** 名前をたどって、iframe の中へ入ります。まだなければ undefined */
  private async enter(page: Page, names: string[]): Promise<{ frame: Frame; element: ElementHandle }[] | undefined> {
    const out: { frame: Frame; element: ElementHandle }[] = []; let parent = page.mainFrame();
    for (const name of names) {
      const hits: { frame: Frame; element: ElementHandle; same: boolean }[] = [];
      for (const frame of parent.childFrames()) {
        const element = await frame.frameElement().catch(() => undefined); if (!element) continue;
        const labels: unknown[] = await element.evaluate((e: any) => [e.getAttribute('title'), e.getAttribute('aria-label'), e.getAttribute('name')]).catch(() => []);
        const same = labels.includes(name); if (same || frame.url().includes(name)) hits.push({ frame, element, same });
      }
      const best = pick(hits, name); if (!best) return undefined;
      out.push(best); parent = best.frame;
    }
    return out;
  }
  /** iframe の中の位置と見え方を、いちばん外のページでのものに直します */
  private async lift(f: Found, at: { element: ElementHandle }[]): Promise<Found> {
    let out = f;
    for (const { element } of at.toReversed()) {
      out = lifted(out, await (element as ElementHandle<Element>).evaluate(offsetIn, out.rect).catch((e) => { throw moving(e) ? new BusyError() : e; }));
    }
    return out;
  }
  /** カーソルのある欄を持つフレーム */
  private async activeFrame(page: Page): Promise<Frame> {
    let now = page.mainFrame();
    for (;;) {
      let next: Frame | undefined;
      for (const f of now.childFrames()) if (await f.frameElement().then((e) => e.evaluate((x: any) => x.getRootNode().activeElement === x)).catch(() => false)) next = f;
      if (!next) return now; now = next;
    }
  }
  async front() { await (await this.page()).bringToFront(); }
  async location() { this.guard(); return (await this.page()).url(); }
  protected abstract contextOf(): BrowserContext;
  /** いまの項目の印と、まだ終わっていない応答の処理 */
  private round = {}; private answering = new Set<Promise<void>>();
  /** シナリオが答えを決めた通信。わざと返した 5xx を、サーバーのつまずきに数えない */
  protected readonly faked = new WeakSet<Request>();
  async route(url: Route['url'], answer: Route['answer']) {
    const { round } = this;
    const reply = async (r: Held) => {
      const q = r.request();
      try {
        const a = typeof answer === 'function' ? await answer({ url: q.url(), method: q.method(), headers: q.headers(), body: q.postData() }) : answer;
        if (a === 'pass') return await r.continue(); if (a === 'abort') return await r.abort();
        this.faked.add(q); await r.fulfill({ status: a.status ?? 200, headers: { 'access-control-allow-origin': '*', ...a.headers }, ...(a.json !== undefined ? { json: a.json } : a.body instanceof Uint8Array ? { body: Buffer.from(a.body), contentType: a.contentType ?? 'application/octet-stream' } : { body: a.body ?? '', contentType: a.contentType ?? 'text/plain; charset=utf-8' }) });
      } catch (e) {
        if (/already handled|has been closed/.test(messageOf(e))) return;
        if (round === this.round) this.unsupported = `通信の差し替えでつまずきました（${plainUrls(q.url())}）: ${plainUrls(messageOf(e).split('\n')[0])}`; await r.abort().catch(() => {});
      }
    };
    await this.contextOf().route(url, (r) => { const work = reply(r); this.answering.add(work); return work.finally(() => { this.answering.delete(work); }); });
  }
  async evaluate(fn: Function, arg: unknown) { this.guard(); return (await this.page()).evaluate(fn as (a: unknown) => unknown, arg); }

  // ---- マウスと指
  async tap({ x, y }: Point, signal?: AbortSignal, _found?: Found) {
    this.guard(); const page = await this.page();
    if (this.touch) return page.touchscreen.tap(x, y);
    await page.mouse.move(x, y, { steps: 12 });
    if (signal?.aborted) throw new StopError();
    // 押しただけで閉じるウィンドウもあるので、押すところから離すところまでを、ひとまとまりとして扱う
    await mayClose(page, async () => { await page.mouse.down(); await delay(60); await page.mouse.up(); });
  }
  async doubleTap({ x, y }: Point, _found?: Found) {
    this.guard(); const page = await this.page();
    if (this.touch) { await page.touchscreen.tap(x, y); await delay(60); return page.touchscreen.tap(x, y); }
    await page.mouse.move(x, y, { steps: 12 }); // page.mouse.dblclick は、押す前にもう一度動かす。その間に閉じたものを、押せたとみなさないように、押すところから自分で送る
    await mayClose(page, async () => { for (const clickCount of [1, 2]) { if (clickCount > 1) await delay(40); await page.mouse.down({ clickCount }); await delay(40); await page.mouse.up({ clickCount }); } });
  }
  async hover({ x, y }: Point) {
    if (this.touch) throw new CheckError('指で操作する画面には、マウスを重ねる操作がありません。項目の skipOn に、実行先の名前を書いてください');
    this.guard(); await (await this.page()).mouse.move(x, y, { steps: 12 });
  }
  async rightClick({ x, y }: Point) {
    if (this.touch) throw new CheckError('指で操作する画面には、右クリックがありません。t.longPress を使うか、項目の skipOn に、実行先の名前を書いてください');
    this.guard(); const { mouse } = await this.page(); await mouse.move(x, y, { steps: 12 }); await mouse.click(x, y, { button: 'right', delay: 60 });
  }
  async longPress({ x, y }: Point, seconds: number, _found?: Found) {
    this.guard(); const page = await this.page();
    if (this.touch) { await this.finger(page, 'touchStart', { x, y }); await delay(seconds * 1000); await this.finger(page, 'touchEnd'); return; }
    const { mouse } = page; await mouse.move(x, y, { steps: 12 }); await mayClose(page, async () => { await mouse.down(); await delay(seconds * 1000); await mouse.up(); });
  }
  private async finger(page: Page, type: 'touchStart' | 'touchMove' | 'touchEnd', p?: Point) { await (await this.session(page)).send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] }); }
  async drag(from: Point, to: Point) { this.guard(); const { mouse } = await this.page(); await mouse.move(from.x, from.y, { steps: 6 }); await mouse.down(); await mouse.move(to.x, to.y, { steps: 30 }); await mouse.up(); }
  async trace(points: Point[], fast = false) {
    this.guard(); const page = await this.page(); const [first, ...rest] = points; const steps = fast ? 8 : 12;
    const move = (p: Point) => this.touch ? this.finger(page, 'touchMove', p) : page.mouse.move(p.x, p.y);
    if (this.touch) await this.finger(page, 'touchStart', first); else { await page.mouse.move(first.x, first.y, { steps: 6 }); await page.mouse.down(); }
    try {
      let from = first;
      for (const to of rest) { for (let i = 1; i <= steps; i++) { await move({ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }); await delay(fast ? 8 : 14); } from = to; }
    } finally { if (this.touch) await this.finger(page, 'touchEnd'); else await page.mouse.up(); }
  }

  // ---- ファイル
  async attach(point: Point, files: string[]) {
    const page = await this.page(); const chooser = page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => undefined);
    await this.tap(point); const c = await chooser; this.guard();
    if (!c) throw new CheckError('押しても、ファイルの選択が開きませんでした。ファイル選択欄（input type="file"）か、それを開くボタンを指してください');
    if (files.length > 1 && !c.isMultiple()) throw new CheckError('この欄で選べるファイルは、1つだけです');
    await c.setFiles(files);
  }
  /** ページの中で作ったイベントではなく、ブラウザの側から落とす。Electron の webUtils.getPathForFile でも、本当の場所が読める */
  async dropFiles({ x, y }: Point, files: string[]) {
    this.guard(); const s = await this.session(await this.page()); const data = { items: [], files, dragOperationsMask: 1 };
    await s.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
    for (let i = 0; i < 4; i++) { await s.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data }); await delay(120); } // 落とせる場所の見た目の変化を、人が見られるようにする
    await s.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
  }
}
