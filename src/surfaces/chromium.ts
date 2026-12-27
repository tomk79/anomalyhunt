import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import type { Rect } from '../types.js';
import { AbortError, BusyError, CheckError, StopError, delay, messageOf } from '../core/errors.js';
import type { inPage } from './in-page.js';
import { inPage as inPageFn } from './in-page.js';
import { WebSurface } from './web-surface.js';

const MOBILE = { width: 390, height: 844 };
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
/** Chrome のウィンドウは、これより狭くできない */
const MIN_WINDOW_WIDTH = 500;

/** Chrome の PC 表示とモバイル表示。毎回、使い捨ての一時プロファイルで起動します。 */
export class ChromiumSurface extends WebSurface {
  private browser?: Browser;
  private context?: BrowserContext;
  private page!: Page;
  private cdp!: CDPSession;
  private windowId = 0;
  private inset = { x: 0, y: 0 };
  private unsupported?: string;

  constructor(readonly view: 'pc' | 'mobile') { super(); }

  private async start(extra: { headless: boolean; args?: string[] }): Promise<Browser> {
    const errors: string[] = [];
    for (const channel of ['chrome', 'msedge', undefined]) {
      try { return await chromium.launch({ ...extra, chromiumSandbox: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, ...(channel ? { channel } : {}), ignoreDefaultArgs: ['--enable-automation'] }); }
      catch (e) { errors.push(`${channel ?? 'chromium'}: ${messageOf(e).split('\n')[0]}`); }
    }
    throw new AbortError('使えるブラウザが見つかりません', ['Google Chrome をインストールしてください', ...errors], 'preflight');
  }

  async preflight() { await (await this.start({ headless: true })).close(); }

  async launch({ url, area }: { url: string; area: Rect }) {
    this.appUrl = url;
    const mobile = this.view === 'mobile';
    this.browser = await this.start({ headless: false, args: [`--window-position=${area.x},${area.y}`, `--window-size=${Math.min(1280, area.width)},${area.height}`, '--disable-save-password-bubble', '--disable-features=Translate'] });
    this.context = await this.browser.newContext({ viewport: null, locale: 'ja-JP', ...(mobile ? { hasTouch: true, userAgent: MOBILE_UA } : {}) });
    this.page = await this.context.newPage();
    this.cdp = await this.context.newCDPSession(this.page);
    ({ windowId: this.windowId } = await this.cdp.send('Browser.getWindowForTarget'));
    // 表示の大きさを差し替える前に、ツールバーの高さを測る
    let last = '';
    for (let i = 0; i < 20; i++) {
      const [ow, oh, iw, ih] = await this.page.evaluate(() => [outerWidth, outerHeight, innerWidth, innerHeight]);
      this.inset = { x: (ow - iw) / 2, y: oh - ih };
      const now = JSON.stringify(this.inset);
      if (now === last && ih > 0 && oh > ih) break;
      last = now; await delay(100);
    }
    const w = mobile ? MIN_WINDOW_WIDTH : Math.min(1280, area.width);
    const h = mobile ? Math.min(MOBILE.height + this.inset.y, area.height) : Math.min(900 + this.inset.y, area.height);
    const left = area.x + Math.max(0, Math.round((area.width - w) / 2));
    await this.cdp.send('Browser.setWindowBounds', { windowId: this.windowId, bounds: { left, top: area.y, width: w, height: h } });
    if (mobile) await this.cdp.send('Emulation.setDeviceMetricsOverride', { width: MOBILE.width, height: h - this.inset.y, deviceScaleFactor: 0, mobile: true });
    this.page.on('dialog', (d) => { if (d.type() === 'beforeunload') return void d.accept().catch(() => {}); this.unsupported = `ブラウザのダイアログ「${d.message()}」が開きました（この版では操作できないため、閉じました）`; void d.dismiss().catch(() => {}); });
    this.context.on('page', (p) => { this.unsupported = '新しいタブが開きました（この版では操作できないため、閉じました）'; void p.close().then(() => this.page.bringToFront()).catch(() => {}); });
    await this.page.bringToFront();
  }

  private guard() {
    if (this.page.isClosed()) throw new CheckError('ブラウザのウィンドウが閉じられました');
    if (this.unsupported) { const m = this.unsupported; this.unsupported = undefined; throw new CheckError(m); }
  }
  async settle() { this.guard(); }
  protected async runInPage(args: Parameters<typeof inPage>) {
    this.guard();
    return this.page.evaluate(`(${inPageFn})(...${JSON.stringify(args)})`).catch((e) => { throw /context was destroyed|Cannot find context/.test(messageOf(e)) ? new BusyError() : e; });
  }
  /** 内側を公開しない部品は、ページの中からは見つけられない。ブラウザの側から探し、あれば見えているとみなす */
  override async shows(texts: string[]) {
    if (await super.shows(texts)) return true;
    const { root } = await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const stack = [root];
    for (let n = stack.pop(); n; n = stack.pop()) {
      if (n.shadowRootType === 'closed') return true;
      stack.push(...n.children ?? [], ...n.shadowRoots ?? [], ...n.contentDocument ? [n.contentDocument] : []);
    }
    return false;
  }
  async open(url: string) { this.guard(); await this.page.goto(url, { waitUntil: 'load', timeout: 30_000 }); }
  async back() { this.guard(); await this.page.goBack({ waitUntil: 'load' }); }
  async reload() { this.guard(); await this.page.reload({ waitUntil: 'load' }); }
  async tap({ x, y }: { x: number; y: number }, signal?: AbortSignal) {
    this.guard();
    if (this.view === 'mobile') return this.page.touchscreen.tap(x, y);
    await this.page.mouse.move(x, y, { steps: 12 });
    if (signal?.aborted) throw new StopError();
    await this.page.mouse.click(x, y, { delay: 60 });
  }
  async type(text: string) { this.guard(); await this.page.keyboard.type(text); }
  async longPress({ x, y }: { x: number; y: number }, seconds: number) {
    this.guard();
    if (this.view === 'mobile') { const touch = (type: 'touchStart' | 'touchEnd') => this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x, y }] : [] }); await touch('touchStart'); await delay(seconds * 1000); await touch('touchEnd'); return; }
    const { mouse } = this.page; await mouse.move(x, y, { steps: 12 }); await mouse.down(); await delay(seconds * 1000); await mouse.up();
  }
  async drag(from: { x: number; y: number }, to: { x: number; y: number }) { this.guard(); const { mouse } = this.page; await mouse.move(from.x, from.y, { steps: 6 }); await mouse.down(); await mouse.move(to.x, to.y, { steps: 30 }); await mouse.up(); }
  async key(key: string, modifiers: string[]) { this.guard(); await this.page.keyboard.press([...modifiers, key].join('+')); }
  screenshot() { return this.page.screenshot(); }
  async toScreen(rect: Rect) {
    const { bounds } = await this.cdp.send('Browser.getWindowBounds', { windowId: this.windowId });
    if (bounds.windowState === 'minimized' || bounds.left === undefined || bounds.top === undefined) return null;
    return { x: bounds.left + this.inset.x + rect.x, y: bounds.top + this.inset.y + rect.y, width: rect.width, height: rect.height };
  }
  override async clearOwnData() {
    // 前の項目で起きたことを、次の項目へ持ち越さない
    this.unsupported = undefined; await this.page.bringToFront();
    // 中身のない 404 を Chrome はエラーにするので、空のページはブラウザの側で返す
    const blank = '**/__anomalyhunt_blank__';
    await this.context!.route(blank, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    try { await super.clearOwnData(); } finally { await this.context!.unroute(blank); }
  }
  protected async clearCookies() {
    await this.context!.clearCookies();
    await this.cdp.send('Storage.clearDataForOrigin', { origin: new URL(this.appUrl).origin, storageTypes: 'all' });
  }
  async alive() { return !!this.browser?.isConnected() && !this.page.isClosed(); }
  async close() { await this.browser?.close().catch(() => {}); }
}
