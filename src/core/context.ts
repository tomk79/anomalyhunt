import type { Rect, Target, TestContext } from '../types.js';
import { describeTarget, type Found, type Surface, type SurfaceTarget } from '../surfaces/surface.js';
import { BusyError, CheckError, StopError, delay, messageOf } from './errors.js';
import type { Gate } from './gate.js';

export interface ContextHooks {
  onStep(operation: string, expect: string, index: number): void;
  onOperation(text: string): void;
  frame(rect: Rect | null): void;
}
const FRAME_MS = 1000, KEY_MS = 90;
/** 読むのに要る時間。日本語を1秒に15字ほど読むとみる */
export const readingTime = (text: string) => Math.min(5000, Math.max(1200, text.length * 65));
const normalize = (t: Target): SurfaceTarget => typeof t === 'string' ? { any: t } : t;

export function createContext(o: { surface: Surface; gate: Gate; hooks: ContextHooks; env: TestContext['env']; timeout: number }): { t: TestContext; /** 中で起きた例外からも、伏せた値を消します */ guard: (body: () => Promise<void>) => Promise<void> } {
  const { surface, gate, hooks } = o;
  let stepIndex = 0, inStep = false;
  const guard = async (body: () => Promise<void>) => {
    try { await body(); } catch (e) { if (e instanceof Error) e.message = mask(e.message); throw e; }
  };
  // 伏せると決めた値と、その入力先。以後の表示・失敗の理由・記録のどこにも出さない
  const secretTexts = new Set<string>(), secretTargets = new Set<string>();
  const mask = (s: string) => [...secretTexts].reduce((a, x) => a.replaceAll(x, '（伏せた値）'), s);

  /** 条件が整うまで繰り返します。一時停止していた時間は、制限時間に数えません。 */
  async function until<T>(probe: () => Promise<{ ok: true; value: T } | { ok: false; why: string }>): Promise<T> {
    let left = o.timeout, why = '';
    for (;;) {
      await gate.pass();
      const t = performance.now();
      const r = await probe().catch((e) => { if (e instanceof BusyError) return { ok: false as const, why: e.message }; throw e; });
      if (r.ok) return r.value;
      why = r.why;
      await delay(120);
      left -= performance.now() - t;
      if (left <= 0) throw new CheckError(`${why}（${o.timeout / 1000} 秒待ちました）`);
    }
  }
  const needStep = (what: string) => { if (!inStep) throw new Error(`${what} は t.step(…) の中に書いてください。操作と期待する結果を、パネルに出すためです`); };

  /** 操作できる状態になるまで待ち、動きが止まった位置を返します */
  async function actionable(target: SurfaceTarget): Promise<Found> {
    let last: Rect | undefined, revealed = false;
    return until(async () => {
      const all = await surface.find(target); const d = describeTarget(target);
      if (!all.length) return { ok: false, why: `${d}が見つかりません` };
      if (all.length > 1) return { ok: false, why: `${d}が ${all.length} 個あり、どれを指すか決められません` };
      const f = all[0], prev = last; last = f.rect;
      if (!prev || Math.abs(prev.x - f.rect.x) + Math.abs(prev.y - f.rect.y) + Math.abs(prev.width - f.rect.width) + Math.abs(prev.height - f.rect.height) > 1) return { ok: false, why: `${d}の動きが止まりません` };
      if ((!f.inView || f.coveredBy) && !revealed) { revealed = true; last = undefined; await surface.reveal(target); return { ok: false, why: `${d}までスクロールできません` }; }
      if (f.coveredBy) return { ok: false, why: `${d}が、ほかのもの（${f.coveredBy}）に隠れています` };
      if (f.disabled) return { ok: false, why: `${d}が無効になっています` };
      return { ok: true, value: f };
    });
  }
  /** 枠を出し、人が見つけるまで待ちます。その間のウィンドウの移動にも付いていきます。 */
  async function point(target: SurfaceTarget): Promise<Found> {
    const found = await actionable(target);
    let active = true;
    const follow = (async () => { while (active) { hooks.frame(await surface.toScreen(found.rect).catch(() => null)); await delay(120); } })();
    try { await gate.sleep(FRAME_MS); } finally { active = false; await follow; hooks.frame(null); }
    // 待っている間に画面が変わることがあるので、位置を取り直す
    return actionable(target);
  }
  async function press(target: SurfaceTarget) {
    const found = await point(target); const { rect } = found;
    await surface.tap({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    return found;
  }
  const op = async (text: string, body: () => Promise<void>) => { needStep(text); await gate.pass(); hooks.onOperation(mask(text)); await body(); };

  const t: TestContext = {
    env: o.env,
    async step(operation, expect, body) {
      if (inStep) throw new Error('t.step の中に t.step は書けません');
      if (!operation?.trim() || !expect?.trim()) throw new Error('t.step には、操作と期待する結果の両方を書いてください');
      await gate.pass();
      inStep = true;
      hooks.onStep(mask(operation), mask(expect), ++stepIndex);
      try {
        await gate.sleep(readingTime(operation + expect));
        await body();
        await gate.sleep(readingTime(expect));
      } finally { inStep = false; }
      gate.stepEnded();
    },
    open: (path) => op(`「${path}」を開く`, () => surface.open(new URL(path, o.env.url).href)),
    tap: (target) => { const t = normalize(target); return op(`${describeTarget(t)}を押す`, async () => { await press(t); }); },
    async fill(target, text, options) {
      const t = normalize(target);
      // 普通の入力欄だと分かったときだけ、値を見せる
      const f = await surface.find(t).catch(() => []);
      const visible = !options?.secret && f.length > 0 && f.every((x) => !x.secret && x.value !== undefined);
      const hide = () => { secretTargets.add(JSON.stringify(t)); if (text) secretTexts.add(text); };
      if (options?.secret || (f.length && !visible)) hide();
      return op(visible ? `${describeTarget(t)}に「${text}」と入力する` : `${describeTarget(t)}に入力する（値は伏せています）`, async () => {
        // 後から現れた欄は、実際に押した時点で判断し直す
        const field = await press(t);
        if (field.secret || field.value === undefined) hide();
        await surface.clearFocused();
        for (const ch of text) { await surface.type(ch); await gate.sleep(KEY_MS); }
      });
    },
    select: (target, label) => { const t = normalize(target); return op(`${describeTarget(t)}で「${label}」を選ぶ`, async () => { await point(t); await surface.select(t, label); }); },
    scrollTo: (target) => {
      const t = normalize(target);
      return op(`${describeTarget(t)}までスクロールする`, async () => {
        await until(async () => (await surface.find(t)).length ? { ok: true, value: 0 } : { ok: false, why: `${describeTarget(t)}が見つかりません` });
        await surface.reveal(t); await gate.sleep(600);
        await until(async () => (await surface.find(t))[0]?.inView ? { ok: true, value: 0 } : { ok: false, why: `${describeTarget(t)}までスクロールできません` });
      });
    },
    back: () => op('前のページへ戻る', () => surface.back()),
    reload: () => op('ページを読み込み直す', () => surface.reload()),
    async see(target) { const t = normalize(target); needStep('t.see'); await until(async () => (await surface.find(t)).length ? { ok: true, value: undefined } : { ok: false, why: `${describeTarget(t)}が見えません` }); },
    async notSee(target) { const t = normalize(target); needStep('t.notSee'); await until(async () => (await surface.find(t)).length ? { ok: false, why: `${describeTarget(t)}が、まだ見えています` } : { ok: true, value: undefined }); },
    async seeCount(target, count) { const t = normalize(target); needStep('t.seeCount'); await until(async () => { const n = (await surface.find(t)).length; return n === count ? { ok: true, value: undefined } : { ok: false, why: `${describeTarget(t)}が ${count} 個のはずですが、${n} 個です` }; }); },
    async seeValue(target, value) {
      const t = normalize(target); needStep('t.seeValue');
      await until(async () => { const f = await surface.find(t); const d = describeTarget(t); return f.length !== 1 ? { ok: false, why: f.length ? `${d}が ${f.length} 個あります` : `${d}が見つかりません` } : f[0].value === value ? { ok: true, value: undefined } : { ok: false, why: f[0].secret || secretTargets.has(JSON.stringify(t)) ? `${d}の値が、期待と違います（値は伏せています）` : `${d}の値が「${value}」のはずですが、「${f[0].value ?? ''}」です` }; });
    },
    async check(description, test) {
      needStep('t.check');
      await until(async () => { try { return await test() === true ? { ok: true, value: undefined } : { ok: false, why: `「${description}」を満たしません` }; } catch (e) { if (e instanceof StopError) throw e; return { ok: false, why: `「${description}」を満たしません（${messageOf(e)}）` }; } });
    },
    watch: (ms) => gate.sleep(ms),
  };
  return { t, guard };
}
