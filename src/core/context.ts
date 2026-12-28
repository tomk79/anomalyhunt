import type { Rect, Target, TestContext } from '../types.js';
import { describeTarget, type Found, type Surface, type SurfaceTarget } from '../surfaces/surface.js';
import { BusyError, CheckError, StopError, delay, maskError, maskWith, messageOf, withTimeout } from './errors.js';
import type { Gate } from './gate.js';

export interface ContextHooks {
  onStep(operation: string, expect: string, index: number): void;
  /** refined は、直前の操作の説明を、詳しいものに置き換えるとき */
  onOperation(text: string, refined?: boolean): void;
  frame(rect: Rect | null): void;
}
const FRAME_MS = 1000, KEY_MS = 90;
/** 読むのに要る時間。日本語を1秒に15字ほど読むとみる */
export const readingTime = (text: string) => Math.min(5000, Math.max(1200, text.length * 65));
const normalize = (t: Target): SurfaceTarget => typeof t === 'string' ? { any: t } : t;

export function createContext(o: { surface: Surface; gate: Gate; hooks: ContextHooks; env: TestContext['env']; timeout: number; /** 項目の最初のページ */ start?: string }): { t: TestContext; /** 中で起きた例外からも、伏せた値を消します */ guard: (body: () => Promise<void>) => Promise<void>; /** 伏せると決めた値 */ secretTexts: ReadonlySet<string>; /** 以後、この項目からは画面にも進行にも触れられなくします。始まっていた画面の操作が終わったら true、終わらなければ false */ end: () => Promise<boolean> } {
  let ended = false;
  const abort = new AbortController(); const inflight = new Set<Promise<unknown>>();
  const track = (r: unknown) => { if (r instanceof Promise) { inflight.add(r); const off = () => { inflight.delete(r); }; r.then(off, off); } return r; };
  const live = () => { if (ended) throw new StopError(); };
  // 打ち切った後に古い判定が返ってきても、次の実行の画面を触らせない
  const limit = <T extends object>(x: T, watch = (r: unknown) => r): T => new Proxy(x, { get(target, key) { const v = Reflect.get(target, key, target); return typeof v === 'function' ? (...a: unknown[]) => { live(); return watch(v.apply(target, a)); } : v; } });
  const surface = limit(o.surface, track), gate = limit(o.gate), hooks = limit(o.hooks);
  const step = () => gate.pass();
  let stepIndex = 0, inStep = false;
  const guard = async (body: () => Promise<unknown> | unknown) => {
    try { await body(); } catch (e) { if (!(e instanceof Error)) throw new Error(mask(messageOf(e))); throw maskError(e, mask); }
  };
  // 伏せると決めた値と、その入力先。以後の表示・失敗の理由・記録のどこにも出さない
  const secretTexts = new Set<string>(), secretTargets = new Set<string>();
  const mask = maskWith(secretTexts);

  /** 条件が整うまで繰り返します。一時停止していた時間は、制限時間に数えません。 */
  async function until<T>(probe: () => Promise<{ ok: true; value: T } | { ok: false; why: string }>, noAnswer = '画面の状態を確かめられません'): Promise<T> {
    let left = o.timeout, why = '';
    for (;;) {
      await gate.pass();
      const t = performance.now();
      const r = await withTimeout(gate.orStop(probe()), Math.max(left, 1), '').catch((e) => {
        if (e instanceof BusyError) return { ok: false as const, why: e.message };
        if (e instanceof Error && e.name === 'Error' && e.message === '') return { ok: false as const, why: why || noAnswer };
        throw e;
      });
      if (r.ok) return r.value;
      why = r.why;
      await delay(120);
      left -= performance.now() - t;
      if (left <= 0) await gate.pass(); // 一時停止中に、失敗へ切り替えない
      if (left <= 0) throw new CheckError(`${why}（${o.timeout / 1000} 秒待ちました）`);
    }
  }
  const needStep = (what: string) => { if (!inStep) throw new Error(`${what} は t.step(…) の中に書いてください。操作と期待する結果を、パネルに出すためです`); };

  /** 操作できる状態になるまで待ち、動きが止まった位置を返します。drop は、ドラッグの移動先。押さないので、ほかのものが重なっていても、無効でもよい */
  async function actionable(target: SurfaceTarget, drop = false): Promise<Found> {
    let last: Rect | undefined, revealed = false;
    return until(async () => {
      const all = await surface.find(target); const d = describeTarget(target);
      if (!all.length) return { ok: false, why: `${d}が見つかりません` };
      if (all.length > 1) return { ok: false, why: `${d}が ${all.length} 個あり、どれを指すか決められません` };
      const f = all[0], prev = last; last = f.rect;
      if (!prev || Math.abs(prev.x - f.rect.x) + Math.abs(prev.y - f.rect.y) + Math.abs(prev.width - f.rect.width) + Math.abs(prev.height - f.rect.height) > 1) return { ok: false, why: `${d}の動きが止まりません` };
      if ((drop ? f.offscreen : !f.inView || f.coveredBy) && !revealed) { revealed = true; last = undefined; await surface.reveal(target, step); return { ok: false, why: `${d}までスクロールできません` }; }
      if (f.coveredBy && !drop) return { ok: false, why: `${d}が、ほかのもの（${f.coveredBy}）に隠れています` };
      if (f.offscreen) return { ok: false, why: `${d}までスクロールできません` };
      if (drop) return { ok: true, value: f };
      if (f.disabled) return { ok: false, why: `${d}が無効になっています` };
      return { ok: true, value: f };
    });
  }
  /** 枠を出し、人が見つけるまで待ちます。その間のウィンドウの移動にも付いていきます。 */
  async function point(target: SurfaceTarget): Promise<Found> {
    const found = await actionable(target);
    let active = true;
    const follow = (async () => { while (active) { hooks.frame(await surface.toScreen(found.rect, found).catch(() => null)); await delay(120); } })().catch(() => {});
    try { await gate.sleep(FRAME_MS); } finally { active = false; await follow; hooks.frame(null); }
    // 待っている間に画面が変わることがあるので、位置を取り直す
    return actionable(target);
  }
  const center = ({ rect }: Found) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  async function press(target: SurfaceTarget) {
    const found = await point(target);
    await surface.tap(center(found), abort.signal, found);
    return found;
  }
  /** 実行先によっては、できない操作がある */
  const able = <K extends 'longPress' | 'drag' | 'key' | 'menu'>(k: K, what: string) => { if (!surface[k]) throw new CheckError(`この実行先では、${what}を使えません。項目の skipOn に、実行先の名前を書いてください`); };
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
    open: (path) => op(`「${path}」を開く`, () => surface.open(o.env.url ? new URL(path, o.env.url).href : path)),
    tap: (target) => { const t = normalize(target); return op(`${describeTarget(t)}を押す`, async () => { await press(t); }); },
    async fill(target, text, options) {
      const t = normalize(target);
      const hide = () => { secretTargets.add(JSON.stringify(t)); if (text) secretTexts.add(text); };
      if (options?.secret) hide();
      return op(`${describeTarget(t)}に入力する`, async () => {
        const before = await press(t);
        // 押す前も後も、普通の入力欄だと確かめられたときだけ、値を見せる
        const now = await surface.find(t);
        if (options?.secret || now.length !== 1 || [before, now[0]].some((x) => x.secret || x.value === undefined)) hide();
        hooks.onOperation(mask(secretTargets.has(JSON.stringify(t)) ? `${describeTarget(t)}に入力する（値は伏せています）` : `${describeTarget(t)}に「${text}」と入力する`), true);
        await surface.clearFocused(now[0], text);
        for (const ch of text) { await surface.type(ch); await gate.sleep(KEY_MS); }
      });
    },
    select: (target, label) => { const t = normalize(target); return op(`${describeTarget(t)}で「${label}」を選ぶ`, async () => { await point(t); await surface.select(t, label, step); }); },
    scrollTo: (target) => {
      const t = normalize(target);
      return op(`${describeTarget(t)}までスクロールする`, async () => {
        if (surface.seek && !(await surface.find(t)).length) await surface.seek(t, step);
        await until(async () => (await surface.find(t)).length ? { ok: true, value: 0 } : { ok: false, why: `${describeTarget(t)}が見つかりません` });
        await surface.reveal(t, step); await gate.sleep(600);
        await until(async () => (await surface.find(t))[0]?.inView ? { ok: true, value: 0 } : { ok: false, why: `${describeTarget(t)}までスクロールできません` });
      });
    },
    back: () => op('前のページへ戻る', () => surface.back()),
    reload: () => op('ページを読み込み直す', () => surface.reload()),
    restart: () => op('アプリを開き直す', async () => { if (surface.restart) await surface.restart(); else await surface.open(new URL(o.start ?? '/', o.env.url).href); }),
    longPress: (target, seconds = 1) => { const t = normalize(target); return op(`${describeTarget(t)}を長く押す`, async () => { able('longPress', '長押し'); const f = await point(t); await surface.longPress!(center(f), seconds, f); }); },
    drag: (from, to) => { const a = normalize(from), b = normalize(to); return op(`${describeTarget(a)}を、${describeTarget(b)}まで動かす`, async () => { able('drag', 'ドラッグ'); await point(a); await actionable(b, true);
      // 移動先までスクロールすると、移動元の位置が変わる。取り直したうえで、両方が画面に入っているかを確かめる
      const start = await actionable(a), ends = await surface.find(b);
      if (ends.length !== 1 || ends[0].offscreen) throw new CheckError(`${describeTarget(a)}と${describeTarget(b)}が、同時に画面に収まりません`);
      await surface.drag!(center(start), center(ends[0])); }); },
    key: (keys) => op(`${keys} キーを押す`, async () => {
      able('key', 'キーの操作'); const parts = keys.split('+').map((k) => k.trim()); const key = parts.pop()!; const names: Record<string, string> = { cmd: 'Meta', command: 'Meta', meta: 'Meta', ctrl: 'Control', control: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift' };
      const modifiers = parts.map((m) => { const n = names[m.toLowerCase()]; if (!n) throw new Error(`t.key の「${m}」は使えません。Meta・Control・Alt・Shift のどれかを書いてください`); return n; }); if (!key) throw new Error('t.key に、押すキーを書いてください');
      await surface.key!(key, modifiers);
    }),
    menu: (...names) => op(`メニューの「${names.join(' > ')}」を選ぶ`, async () => { able('menu', 'メニューバー'); if (names.length < 2) throw new Error("t.menu には、t.menu('ファイル', '保存') のように、メニューの名前から順に書いてください"); await surface.menu!(names); }),
    async see(target) { const t = normalize(target); needStep('t.see'); await until(async () => (await surface.find(t)).length ? { ok: true, value: undefined } : { ok: false, why: `${describeTarget(t)}が見えません` }); },
    async notSee(target) { const t = normalize(target); needStep('t.notSee'); await until(async () => (await surface.find(t)).length ? { ok: false, why: `${describeTarget(t)}が、まだ見えています` } : { ok: true, value: undefined }); },
    async seeCount(target, count) { const t = normalize(target); needStep('t.seeCount'); await until(async () => { const n = (await surface.find(t)).length; return n === count ? { ok: true, value: undefined } : { ok: false, why: `${describeTarget(t)}が ${count} 個のはずですが、${n} 個です` }; }); },
    async seeValue(target, value) {
      const t = normalize(target); needStep('t.seeValue');
      await until(async () => { const f = await surface.find(t); const d = describeTarget(t); return f.length !== 1 ? { ok: false, why: f.length ? `${d}が ${f.length} 個あります` : `${d}が見つかりません` } : f[0].value === value ? { ok: true, value: undefined } : { ok: false, why: f[0].secret || secretTargets.has(JSON.stringify(t)) ? `${d}の値が、期待と違います（値は伏せています）` : `${d}の値が「${value}」のはずですが、「${f[0].value ?? ''}」です` }; });
    },
    async check(description, test) {
      needStep('t.check');
      await until(async () => { try { return await test() === true ? { ok: true, value: undefined } : { ok: false, why: `「${description}」を満たしません` }; } catch (e) { if (e instanceof StopError) throw e; return { ok: false, why: `「${description}」を満たしません（${messageOf(e)}）` }; } }, `「${description}」の判定から、答えが返ってきません`);
    },
    watch: (ms) => gate.sleep(ms),
  };
  // await を付け忘れた操作の例外は、項目の外へ直接出る。操作ごとにも伏せておく
  for (const [k, f] of Object.entries(t)) if (typeof f === 'function') (t as any)[k] = (...a: unknown[]) => guard(() => (f as Function)(...a));
  return { t, guard, secretTexts, end: () => { ended = true; abort.abort(); return withTimeout(Promise.allSettled([...inflight]).then(() => true), 3000, '').catch(() => false); } };
}
