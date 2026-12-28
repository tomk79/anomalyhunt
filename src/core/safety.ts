import type { OpenedStorage, StorageContext } from '../types.js';
import type { Surface } from '../surfaces/surface.js';
import { AbortError, NotStartedError, messageOf, withTimeout } from './errors.js';

const BY_APP = '動いているアプリ越しに見た、テスト専用の目印';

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
    await this.look('保存先にある、テスト専用の目印', () => this.storage.readMarker(this.ctx), started);
    if (surface.begin && !started && !this.ctx.url) return;
    await this.look(BY_APP, () => this.storage.seenByApp(this.ctx), started);
  }

  /** 消した後に開き直したアプリが、まだテスト専用の接続先を使っているか。接続先をアプリの中に保存していると、消したときに普段の接続先へ戻ることがある */
  async verifyAgain(): Promise<void> {
    const { screen } = this.ctx; if (this.storage.browserOnly || !screen) return;
    // いま開き直したばかりなので、もう一度は開き直さない。初めて起動したときの画面を、確認のために失わせない
    const ctx = { ...this.ctx, screen: { shows: screen.shows, restart: async () => {} } };
    await this.look(BY_APP, () => this.storage.seenByApp(ctx), true, '開き直したアプリの接続先がテスト専用だと確認できないため、シナリオを始めずに中止しました。');
  }

  private async look(what: string, read: () => Promise<unknown>, started: boolean, stopped?: string) {
    const expected = this.storage.marker; let seen: unknown;
    const work = Promise.resolve().then(read); this.watch(work, '接続先の確認');
    try { seen = await withTimeout(work, this.timeoutMs, '時間内に答えがありませんでした'); }
    catch (e) {
      // 画面を使って確かめる書き方では、起動した後の確認に任せる。消すのは、その確認の後だけ
      if (!started && e instanceof NotStartedError) return;
      throw this.refuse(`${what}を読めませんでした（${messageOf(e)}）`, stopped); }
    if (typeof seen !== 'string' || seen !== expected) throw this.refuse(`${what}が一致しません（期待: ${expected} ／ 実際: ${JSON.stringify(seen) ?? 'なし'}）`, stopped);
  }

  /** within は、消す処理に制限時間を掛け、終わったかどうかを見張る役です */
  async reset(surface: Surface, within: (work: () => Promise<void>, what: string) => Promise<void> = (w) => w()): Promise<void> {
    await resetAll([{ safety: this, surface }], within);
  }
  /** 保存先を空にします。確認を済ませ、アプリを閉じた後にだけ、resetAll から呼びます */
  async clear() { await this.storage.reset(this.ctx); }
  get seed(): (() => Promise<void>) | undefined { const { storage, ctx } = this; return storage.seed && (() => storage.seed!(ctx)); }

  private refuse(reason: string, stopped = '接続先がテスト専用だと確認できないため、何も消さずに中止しました。'): AbortError {
    return new AbortError(`${stopped}\n理由: ${reason}`,
      ['アプリが、テスト専用の保存先につながる設定で起動しているかを確かめてください', '設定ファイルの storage（readMarker・seenByApp）を確かめてください'], 'safety');
  }
}

/** 一緒に動かすアプリを、まとめて初期状態に戻します。1つでも確かめられなければ、どれも消しません */
export async function resetAll(parts: { safety: Safety; surface: Surface }[], within: (work: () => Promise<void>, what: string) => Promise<void> = (w) => w()): Promise<void> {
  for (const { safety, surface } of parts) await safety.verify(surface);
  // 動いているアプリの足元で、ファイルを消さない
  for (const { surface } of parts) await surface.halt?.();
  for (const { safety } of parts) await within(() => safety.clear(), 'リセット');
  for (const { surface } of parts) await surface.clearOwnData();
  // 初期データは、アプリ自身の保存場所にも置ける。どちらも空にしてから置く
  for (const { safety: { seed } } of parts) if (seed) await within(seed, '初期データの用意');
}
