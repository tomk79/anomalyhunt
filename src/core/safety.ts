import type { OpenedStorage, StorageContext } from '../types.js';
import type { Surface } from '../surfaces/surface.js';
import { AbortError, NotStartedError, messageOf, withTimeout } from './errors.js';

/**
 * 保存先を消す処理は、すべてここを通ります。
 * 直接読んだ目印と、アプリ越しに見えた目印の両方が一致しない限り、reset を呼びません。
 */
export class Safety {
  constructor(private storage: OpenedStorage, private ctx: StorageContext, private timeoutMs = 10_000,
    /** 待つのをやめた後も続くかもしれない処理を、見張る役です。確認の中で書き込むアプリもあるためです */
    private watch: (work: Promise<unknown>, what: string) => void = () => {}) {}

  /** started は、アプリそのものを動かす実行先で、アプリがもう動いているか。動く前は、画面越しには確かめられません */
  async verify(surface: Surface, started = true): Promise<void> {
    if (!surface.isolated) throw this.refuse('製品の画面が、普段使いのブラウザやデバイスから切り離されていません');
    if (started) await surface.verifyIsolation?.();
    if (this.storage.browserOnly) return;
    const expected = this.storage.marker;
    const look = async (what: string, read: () => Promise<unknown>) => {
      let seen: unknown;
      const work = Promise.resolve().then(read); this.watch(work, '接続先の確認');
      try { seen = await withTimeout(work, this.timeoutMs, '時間内に答えがありませんでした'); }
      catch (e) {
        // 画面を使って確かめる書き方では、起動した後の確認に任せる。消すのは、その確認の後だけ
        if (!started && e instanceof NotStartedError) return;
        throw this.refuse(`${what}を読めませんでした（${messageOf(e)}）`); }
      if (typeof seen !== 'string' || seen !== expected) throw this.refuse(`${what}が一致しません（期待: ${expected} ／ 実際: ${JSON.stringify(seen) ?? 'なし'}）`);
    };
    await look('保存先にある、テスト専用の目印', () => this.storage.readMarker(this.ctx));
    if (surface.begin && !started && !this.ctx.url) return;
    await look('動いているアプリ越しに見た、テスト専用の目印', () => this.storage.seenByApp(this.ctx));
  }

  /** within は、消す処理に制限時間を掛け、終わったかどうかを見張る役です */
  async reset(surface: Surface, within: (work: () => Promise<void>, what: string) => Promise<void> = (w) => w()): Promise<void> {
    await this.verify(surface);
    // 動いているアプリの足元で、ファイルを消さない
    await surface.halt?.();
    await within(() => this.storage.reset(this.ctx), 'リセット');
    await surface.clearOwnData();
  }

  private refuse(reason: string): AbortError {
    return new AbortError(`接続先がテスト専用だと確認できないため、何も消さずに中止しました。\n理由: ${reason}`,
      ['アプリが、テスト専用の保存先につながる設定で起動しているかを確かめてください', '設定ファイルの storage（readMarker・seenByApp）を確かめてください'], 'safety');
  }
}
