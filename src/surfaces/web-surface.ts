import type { Rect } from '../types.js';
import { CheckError } from '../core/errors.js';
import { inPage } from './in-page.js';
import type { AppStart, Found, Pasted, Surface, SurfaceTarget } from './surface.js';

/** ウェブを映す画面に共通の部分。要素の検索はページの外から実行します。 */
export abstract class WebSurface implements Surface {
  abstract readonly view: string;
  readonly isolated: boolean = true;
  protected appUrl = '';
  protected abstract runInPage(args: Parameters<typeof inPage>): Promise<any>;

  find(target: SurfaceTarget): Promise<Found[]> { return this.runInPage(['find', target]); }
  async reveal(target: SurfaceTarget) { await this.runInPage(['reveal', target]); }
  async select(target: SurfaceTarget, label: string) {
    const r = await this.runInPage(['select', target, label]);
    if (r === 'not-select') throw new CheckError('対象が選択欄（select）ではありません');
    if (r === 'no-option') throw new CheckError(`選択肢「${label}」がないか、選べません`);
  }
  shows(texts: string[]): Promise<boolean> { return this.runInPage(['shows', undefined, texts]); }
  async clearFocused() {
    if (!await this.runInPage(['clearFocused'])) throw new CheckError('押しても入力欄にカーソルが入りませんでした');
  }
  /** アプリのコードが動かない、同じオリジンの空のページで消します。動作中のアプリに書き戻されないためです。 */
  async clearOwnData() {
    await this.open(new URL('/__anomalyhunt_blank__', this.appUrl).href);
    await this.runInPage(['clearData']);
    await this.clearCookies();
  }
  async setPicker(target: SurfaceTarget, text: string) { return await this.runInPage(['setPicker', target, text]) || 'missing'; }
  focused(): Promise<{ secret: boolean } | null> { return this.runInPage(['focused']); }
  async paste(content: Pasted) { await this.runInPage(['paste', undefined, content]); }
  async recalibrate() {}
  abstract settle(): Promise<void>;
  protected abstract clearCookies(): Promise<void>;
  abstract preflight(headless?: boolean): Promise<void>;
  abstract launch(o: AppStart): Promise<void>;
  abstract open(url: string): Promise<void>;
  abstract back(): Promise<void>;
  abstract reload(): Promise<void>;
  abstract tap(p: { x: number; y: number }, signal?: AbortSignal, found?: Found): Promise<void>;
  abstract type(text: string): Promise<void>;
  abstract screenshot(): Promise<Buffer>;
  abstract toScreen(rect: Rect, found?: Found): Promise<Rect | null>;
  abstract alive(): Promise<boolean>;
  abstract close(): Promise<string | void>;
}
