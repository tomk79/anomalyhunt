import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { AppContext, DeviceContext, Rect, SeeOptions, SwipeDirection, TabContext, Target, TestContext, TypeOptions, WindowBounds } from '../types.js';
import { describeTarget, type Found, type Outside, type Pasted, type Point, type Surface, type SurfaceTarget } from '../surfaces/surface.js';
import { AbortError, BusyError, CheckError, SkipError, StopError, delay, maskError, maskWith, messageOf, withTimeout } from './errors.js';
import type { Gate } from './gate.js';
import { plainText, shownUrl, urlMatches, urlWritten } from './urls.js';
import { OS } from '../platform/os.js';

export interface ContextHooks {
  /** byHand は、人に操作してもらうステップ */
  onStep(operation: string, expect: string, index: number, byHand: boolean): void;
  /** refined は、直前の操作の説明を、詳しいものに置き換えるとき */
  onOperation(text: string, refined?: boolean): void;
  frame(rect: Rect | null): void;
}
/** 値をまとめて入れる欄の、値の書き方 */
const PICKERS: Record<string, string> = { date: '2026-12-28', time: '09:30', 'datetime-local': '2026-12-28T09:30', month: '2026-12', week: '2026-W52', color: '#ff8800', range: '選べる範囲の数' };
const FRAME_MS = 1000, KEY_MS = 90, BY_HAND_MS = 300_000, DOWNLOAD_MS = 60_000;
/** 貼り付けるファイルの種類 */
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html' };
const SIDES: Record<SwipeDirection, [string, number, number]> = { up: ['上', 0, -1], down: ['下', 0, 1], left: ['左', -1, 0], right: ['右', 1, 0] };
const sizeOf = (b: Partial<WindowBounds>) => ([['x', '左'], ['y', '上'], ['width', '幅'], ['height', '高さ']] as const).filter(([k]) => b[k] !== undefined).map(([k, n]) => `${n} ${b[k]}`).join('・');
/** 読むのに要る時間。日本語を1秒に15字ほど読むとみる */
export const readingTime = (text: string) => Math.min(5000, Math.max(1200, text.length * 65));
const normalize = (t: Target): SurfaceTarget => typeof t === 'string' ? { any: t } : t;

export interface ContextOptions {
  surface: Surface; gate: Gate; hooks: ContextHooks; env: TestContext['env']; timeout: number;
  /** 項目の最初のページ */
  start?: string;
  /** 一緒に動いているアプリ */
  instances?: Record<string, { surface: Surface; url: string; start?: string }>;
  /** ファイルの相対パスの基準 */
  dir?: string;
  /** 前の項目で入力したものも含めて、伏せる値を置き換えます。省くと、この項目の分だけ */
  mask?: (text: string) => string;
  /** 画面を出していなければ false。人の操作を待てない */
  attended?: boolean;
}
export interface RunningContext {
  t: TestContext;
  /** 中で起きた例外からも、伏せた値を消します */
  guard: <T>(body: () => Promise<T> | T) => Promise<T>;
  /** 伏せると決めた値 */
  secretTexts: ReadonlySet<string>;
  /** 伏せる欄の前の中身を読めず、画面に残っていても見つけられないか */
  unreadable: () => boolean;
  /** 最後に操作したか、確かめた画面 */
  active: () => Surface;
  /** 以後、この項目からは画面にも進行にも触れられなくします。始まっていた画面の操作が終わったら true、終わらなければ false */
  end: () => Promise<boolean>;
}

export function createContext(o: ContextOptions): RunningContext {
  let ended = false;
  const abort = new AbortController(); const inflight = new Set<Promise<unknown>>();
  const track = (r: unknown) => { if (r instanceof Promise) { inflight.add(r); const off = () => { inflight.delete(r); }; r.then(off, off); } return r; };
  const live = () => { if (ended) throw new StopError(); };
  // 打ち切った後に古い判定が返ってきても、次の実行の画面を触らせない
  const limit = <T extends object>(x: T, watch = (r: unknown) => r): T => new Proxy(x, { get(target, key) { const v = Reflect.get(target, key, target); return typeof v === 'function' ? (...a: unknown[]) => { live(); return watch(v.apply(target, a)); } : v; } });
  const gate = limit(o.gate), hooks = limit(o.hooks);
  const step = () => gate.pass();
  let stepIndex = 0, inStep = false;
  /** 最後に触れた画面と、最後に手前へ出した画面 */
  let active = o.surface, front = o.surface;
  /** 人の操作を待つステップの間の、判定の制限時間 */
  let patience: number | undefined;
  /** t.check の中か。待つ間に何度も動くので、そこでの処理は操作として記録しない */
  let checking = 0;
  const guard = async <T>(body: () => Promise<T> | T): Promise<T> => {
    try { return await body(); } catch (e) { if (!(e instanceof Error)) throw new Error(mask(messageOf(e))); throw maskError(e, mask); }
  };
  // 伏せると決めた値と、その入力先。以後の表示・失敗の理由・記録のどこにも出さない
  const secretTexts = new Set<string>();
  const mask = maskWith(secretTexts);
  /** 伏せる入力があったか。空にするだけのときは、伏せる値が分からないまま、前の値が残ることもある */
  let hiding = false;
  /** 伏せる欄の前の中身を読めなかったか。残っていても、画面から見つけられない */
  let unreadable = false;

  /** 画面の裏で起きた、失敗とみなすと決めたこと。t.check やシナリオの中で例外を受け止めても、見のがさないように、判定とは別に調べる */
  const trouble = () => [['', o.surface] as const, ...Object.entries(o.instances ?? {}).map(([n, x]) => [`［${n}］`, x.surface] as const)].flatMap(([n, s]) => { const why = s.trouble?.(o.mask ?? mask); return why ? [`${n}${why}`] : []; }).join('\n');
  const assertQuiet = () => { const why = trouble(); if (why) throw new CheckError(why); };
  /** 条件が整うまで繰り返します。一時停止していた時間は、制限時間に数えません。 */
  async function until<T>(probe: () => Promise<{ ok: true; value: T } | { ok: false; why: string }>, { timeout = patience ?? o.timeout, noAnswer = '画面の状態を確かめられません' }: SeeOptions & { noAnswer?: string } = {}): Promise<T> {
    let left = timeout, why = '';
    for (;;) {
      await gate.pass(); assertQuiet();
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
      if (left <= 0) throw new CheckError(`${why}（${timeout / 1000} 秒待ちました）`);
    }
  }
  const needStep = (what: string) => { if (!inStep) throw new Error(`${what} は t.step(…) の中に書いてください。操作と期待する結果を、パネルに出すためです`); };

  /** 1つの画面に対する、操作と判定。label は、アプリが複数あるときの呼び名 */
  function appContext(raw: Surface, { url, start, label }: { url: string; start?: string; label?: string }): AppContext {
    const surface = limit(raw, track);
    const secretTargets = new Set<string>(); /** いまカーソルのある欄の値を、伏せると決めているか */ let focusSecret = false; /** カーソルがパスワード欄にあるかもしれないか。最後に押したものと、Tab で移ったかで決める */ let onSecret = false;
    /** t.window で付けた呼び名 */
    let named: string | undefined;

    /** 操作できる状態になるまで待ち、動きが止まった位置を返します。drop は、ドラッグの移動先。押さないので、ほかのものが重なっていても、無効でもよい。seen には、操作できないものも含めて、見つけるたびに渡します */
    async function actionable(target: SurfaceTarget, drop = false, seen?: (f: Found) => void): Promise<Found> {
      let last: Rect | undefined, revealed = false;
      return until(async () => {
        const all = await surface.find(target); const d = describeTarget(target); if (seen) all.forEach(seen);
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
    async function point(target: SurfaceTarget, seen?: (f: Found) => void): Promise<Found> {
      const found = await actionable(target, false, seen);
      let on = true;
      const follow = (async () => { while (on) { const at = await surface.toScreen(found.rect, found).catch(() => null); hooks.frame(at); if (!at) await surface.highlight?.(found.rect, found); await delay(120); } })().catch(() => {});
      try { await gate.sleep(FRAME_MS); } finally { on = false; await follow; hooks.frame(null); await surface.highlight?.(null).catch(() => {}); }
      // 待っている間に画面が変わることがあるので、位置を取り直す
      return actionable(target, false, seen);
    }
    const center = ({ rect }: Found) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    async function press(target: SurfaceTarget, seen?: (f: Found) => void) {
      return tapOn(target, await point(target, seen));
    }
    async function tapOn(target: SurfaceTarget, found: Found) {
      focusSecret = secretTargets.has(JSON.stringify(target)); onSecret = !!found.secret;
      await surface.tap(center(found), abort.signal, found);
      return found;
    }
    /** 実行先によっては、できない操作がある */
    const able = <K extends keyof Surface>(k: K, what: string): NonNullable<Surface[K]> => { const v = surface[k]; if (!v) throw new CheckError(`この実行先では、${what}を使えません。項目の skipOn に、実行先の名前を書いてください`); return v; };
    const op = async <T>(text: string, body: () => Promise<T>): Promise<T> => {
      needStep(text); await gate.pass(); hooks.onOperation(mask(told(text))); active = raw;
      if (front !== raw) { front = raw; await surface.front?.(); }
      return body();
    };
    const told = (text: string) => `${[label, named].filter(Boolean).map((n) => `［${n}］`).join('')}${text}`;
    /** 待って確かめる判定 */
    const judge = async (what: string, probe: () => Promise<string | undefined>, options?: SeeOptions) => { needStep(what); active = raw; await until(async () => { const why = await probe(); return why === undefined ? { ok: true, value: undefined } : { ok: false, why: told(why) }; }, options); };
    /** 1つに決まる対象を確かめる判定 */
    const judgeOne = (what: string, target: Target, probe: (f: Found, d: string) => string | undefined, options?: SeeOptions) => { const t = normalize(target), d = describeTarget(t); return judge(what, async () => { const f = await surface.find(t); return f.length === 1 ? probe(f[0], d) : f.length ? `${d}が ${f.length} 個あります` : `${d}が見つかりません`; }, options); };
    /** 最後の手段の処理。t.check の中では、判定の一部として静かに動かす */
    const run = <R>(text: string, body: () => Promise<unknown>, timeout = patience ?? o.timeout): Promise<R> => {
      const go = () => withTimeout(gate.orStop(body()), timeout, `「${text}」の処理から、答えが返ってきません（${timeout / 1000} 秒待ちました）`) as Promise<R>;
      return checking ? go() : op(`${text}（処理の実行）`, go);
    };

    const t: AppContext = {
    open: (to) => op(`「${to}」を開く`, () => surface.open(url ? new URL(to, url).href : to)),
    tap: (target) => { const t = normalize(target); return op(`${describeTarget(t)}を押す`, async () => { await press(t); }); },
    async fill(target, text, options) {
      checkInterval(options);
      const t = normalize(target);
      const hide = () => { hiding = true; secretTargets.add(JSON.stringify(t)); if (text) secretTexts.add(text); };
      if (options?.secret) hide();
      // 押せなかったり、欄を空にできなかったり、アプリが書き戻したりすると、前の中身が残る。それも伏せる。パスワード欄は、画面には「•」しか出ない
      const hideOld = (x: Found) => { if (x.value?.trim()) secretTexts.add(x.value); else if (x.value === undefined && !x.secret) unreadable = true; };
      return op(`${describeTarget(t)}に入力する`, async () => {
        const found = await point(t, (x) => { if (x.secret || secretTargets.has(JSON.stringify(t))) hideOld(x); });
        if (found.picker && surface.setPicker) {
          const d = describeTarget(t), hidden = secretTargets.has(JSON.stringify(t)); hooks.onOperation(mask(told(hidden ? `${d}に入力する（値は伏せています）` : `${d}に「${text}」と入力する`)), true);
          // ラベルを指していると、欄が無効なことは、ここで初めて分かる
          const r = await until(async () => { const value = await surface.setPicker!(t, text); return value === 'disabled' ? { ok: false, why: `${d}が無効になっています` } : { ok: true, value }; }); if (r !== 'ok') throw new CheckError(r === 'invalid' ? `${d}に、その値は入れられません（書き方: ${PICKERS[found.picker] ?? found.picker}）` : r === 'readonly' ? `${d}は、書き換えられない欄です` : `${d}が見つかりません`);
          focusSecret = hidden; onSecret = false; await gate.sleep(KEY_MS); return;
        }
        const before = await tapOn(t, found);
        // 押す前も後も、普通の入力欄だと確かめられたときだけ、値を見せる。押すと欄が動いて見失うことがあるので、そのときは、カーソルのある欄で確かめる
        const now = await surface.find(t), plain = (x: Found) => !x.secret && x.value !== undefined;
        const cursor = now.length !== 1 || options?.secret === false ? await surface.focused?.() : undefined;
        const sure = options?.secret === false || (now.length === 1 ? [before, now[0]].every(plain) : plain(before) && cursor?.secret === false);
        if (options?.secret || !sure || cursor?.secret || [before, ...now].some((x) => x.secret)) hide();
        focusSecret = secretTargets.has(JSON.stringify(t));
        if (focusSecret) { [before, ...now].forEach(hideOld); if (now.length !== 1) unreadable = true; }
        hooks.onOperation(mask(told(focusSecret ? `${describeTarget(t)}に入力する（値は伏せています）` : `${describeTarget(t)}に「${text}」と入力する`)), true);
        await surface.clearFocused(now[0], text);
        for (const ch of text) { await surface.type(ch); await between(options); }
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
    restart: () => op('アプリを開き直す', async () => { named = undefined; if (surface.restart) await surface.restart(); else await surface.open(new URL(start ?? '/', url).href); }),
    longPress: (target, seconds = 1) => { const t = normalize(target); return op(`${describeTarget(t)}を長く押す`, async () => { const go = able('longPress', '長押し'); const f = await point(t); onSecret = !!f.secret; await go(center(f), seconds, f); }); },
    drag: (from, to) => { const a = normalize(from), b = normalize(to); return op(`${describeTarget(a)}を、${describeTarget(b)}まで動かす`, async () => { const go = able('drag', 'ドラッグ'); await point(a); await actionable(b, true);
      // 移動先までスクロールすると、移動元の位置が変わる。取り直したうえで、両方が画面に入っているかを確かめる
      const start = await actionable(a), ends = await surface.find(b);
      if (ends.length !== 1 || ends[0].offscreen) throw new CheckError(`${describeTarget(a)}と${describeTarget(b)}が、同時に画面に収まりません`);
      await go(center(start), center(ends[0])); }); },
    key: (keys) => op(`${keys} キーを押す`, async () => {
      const go = able('key', 'キーの操作'); const parts = keys.split('+').map((k) => k.trim()); const key = parts.pop()!; const names: Record<string, string> = { controlormeta: OS === 'macos' ? 'Meta' : 'Control', commandorcontrol: OS === 'macos' ? 'Meta' : 'Control', cmdorctrl: OS === 'macos' ? 'Meta' : 'Control', cmd: 'Meta', command: 'Meta', meta: 'Meta', ctrl: 'Control', control: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift' };
      const modifiers = parts.map((m) => { const n = names[m.toLowerCase()]; if (!n) throw new Error(`t.key の「${m}」は使えません。ControlOrMeta・Meta・Control・Alt・Shift のどれかを書いてください`); return n; }); if (!key) throw new Error('t.key に、押すキーを書いてください');
      if (key === 'Tab') onSecret = true; // どの欄へ移ったかは分からない
      await go(key, modifiers);
    }),
    menu: (...names) => op(`メニューの「${names.join(' > ')}」を選ぶ`, async () => { const go = able('menu', 'メニューバー'); if (names.length < 2) throw new Error("t.menu には、t.menu('ファイル', '保存') のように、メニューの名前から順に書いてください"); await go(names); }),
    doubleTap: (target) => { const t = normalize(target); return op(`${describeTarget(t)}をダブルクリックする`, async () => { const go = able('doubleTap', 'ダブルクリック'); const f = await point(t); onSecret = !!f.secret; await go(center(f), f); }); },
    hover: (target) => { const t = normalize(target); return op(`${describeTarget(t)}に、マウスを重ねる`, async () => { const go = able('hover', 'マウスを重ねる操作'); const f = await point(t); await go(center(f), f); }); },
    rightClick: (target) => { const t = normalize(target); return op(`${describeTarget(t)}を右クリックする`, async () => { const go = able('rightClick', '右クリック'); const f = await point(t); onSecret = !!f.secret; await go(center(f), f); }); },
    type(text, options) {
      checkInterval(options);
      if (options?.secret) { hiding = true; if (text) secretTexts.add(text); }
      // 途中で止められても、キーボードを戻し終えるまでを、この項目の操作として待つ
      return track(op('いまの位置に入力する', async () => {
        const hidden = await hideTyped(text, options?.secret); hooks.onOperation(mask(told(hidden ? 'いまの位置に入力する（値は伏せています）' : `いまの位置に「${text}」と入力する`)), true);
        try { for (const ch of text) { await (surface.insert ? surface.insert(ch) : surface.type(ch)); await between(options); } }
        finally { await raw.insertEnd?.(); }
      })) as Promise<void>;
    },
    paste: (content) => op(typeof content === 'string' ? '文字を貼り付ける' : `${nameFiles(content.files)}を貼り付ける`, async () => {
      const go = able('paste', '貼り付け'); const data: Pasted = { files: [] };
      if (typeof content === 'string') { data.text = content; if (!await hideTyped(content)) hooks.onOperation(mask(told(`「${content}」を貼り付ける`)), true); }
      else for (const f of await files(content.files)) data.files.push({ name: path.basename(f), type: MIME[path.extname(f).slice(1).toLowerCase()] ?? 'application/octet-stream', base64: (await readFile(f)).toString('base64') });
      await go(data); await gate.sleep(600);
    }),
    draw: (target, points) => { const t = normalize(target); return op(`${describeTarget(t)}の中に線を描く`, async () => {
      const go = able('trace', '線を描く操作'); if (points.length < 2 || points.flat().some((n) => !(n >= 0 && n <= 1))) throw new Error('t.draw の点は、2つ以上を、0 から 1 の割合で書いてください（例: [[0.1, 0.1], [0.9, 0.9]]）');
      const { rect: r } = await point(t); const on = (k: number, from: number, size: number) => from + Math.min(Math.max(k * size, 1), size - 1);
      await go(points.map(([x, y]): Point => ({ x: on(x, r.x, r.width), y: on(y, r.y, r.height) })));
    }); },
    swipe: (target, direction, distance) => { const t = normalize(target); return op(`${describeTarget(t)}を${SIDES[direction]?.[0] ?? ''}へ払う`, async () => {
      const go = able('trace', '払う操作'); if (!Object.hasOwn(SIDES, direction)) throw new Error('t.swipe の向きは、up・down・left・right のどれかを書いてください');
      const f = await point(t); const [, dx, dy] = SIDES[direction], size = dx ? f.rect.width : f.rect.height, c = center(f); const long = distance ?? Math.max(size * 0.7, 200);
      // 対象の中から始め、動きの真ん中が、なるべく対象の真ん中に来るようにする
      const back = Math.min(long / 2, size * 0.4); await go([{ x: c.x - dx * back, y: c.y - dy * back }, { x: c.x + dx * (long - back), y: c.y + dy * (long - back) }], true); await gate.sleep(400);
    }); },
    attach: (target, list) => { const t = normalize(target); return op(`${describeTarget(t)}で、${nameFiles(list)}を選ぶ`, async () => { const go = able('attach', 'ファイルの選択'); const given = await files(list); await go(center(await point(t)), given, t); }); },
    dropFiles: (target, list) => { const t = normalize(target); return op(`${describeTarget(t)}に、${nameFiles(list)}を落とす`, async () => { const go = able('dropFiles', 'ファイルを落とす操作'); const given = await files(list); await go(center(await point(t)), given, t); }); },

    window: (which, name) => op(which ? `${name ? `「${name}」` : describeWindow(which)}のウィンドウに切り替える` : '手前のウィンドウに切り替える', async () => {
      const go = able('useWindow', 'ウィンドウの切り替え'); named = undefined; if (!which) { await go(); return; }
      if (which.title === undefined && which.url === undefined && which.nth === undefined) throw new Error('t.window には、title・url・nth のどれかを書いてください');
      await until(async () => { const n = await go(which); return n === 1 ? { ok: true, value: undefined } : { ok: false, why: n ? `${describeWindow(which)}のウィンドウが ${n} 個あり、どれを指すか決められません（nth で、開いた順番を書けます）` : `${describeWindow(which)}のウィンドウがありません` }; });
      named = name;
    }),
    setWindow: (bounds) => op(`ウィンドウを、${sizeOf(bounds)} にする`, async () => { const go = able('setBounds', 'ウィンドウの位置と大きさの変更'); if (!sizeOf(bounds)) throw new Error('t.setWindow には、x・y・width・height のどれかを書いてください'); await go(bounds); await gate.sleep(600); }),
    seeWindow: async (bounds, options) => {
      const go = able('bounds', 'ウィンドウの位置と大きさの確認'); const keys = (['x', 'y', 'width', 'height'] as const).filter((k) => bounds[k] !== undefined); if (!keys.length) throw new Error('t.seeWindow には、x・y・width・height のどれかを書いてください');
      await judge('t.seeWindow', async () => { const now = await go(); return keys.every((k) => Math.abs(now[k] - bounds[k]!) <= 2) ? undefined : `ウィンドウが ${sizeOf(bounds)} のはずですが、${sizeOf(Object.fromEntries(keys.map((k) => [k, Math.round(now[k])])))} です`; }, options);
    },

    answerDialog: (answer) => op(`次に開くダイアログには、${answer === true ? 'OK' : answer === false ? 'キャンセル' : `「${answer}」`}で答えることにする`, async () => { able('answerDialog', 'ダイアログへの答え')(answer); }),
    seeDialog: async (message, options) => {
      if (!surface.dialogTexts) able('dialogTexts', 'ダイアログの確認');
      await judge('t.seeDialog', async () => { await surface.pollDialog?.(); const [text] = surface.dialogTexts!; if (text === undefined) return `「${message}」のダイアログが開きません`; if (!text.includes(message)) return `ダイアログの文言が「${message}」のはずですが、「${text}」です`; surface.dialogTexts!.shift(); return undefined; }, options);
    },
    route: (to, answer) => op(`通信を差し替える（${to}）`, async () => { await able('route', '通信の差し替え')(to, answer); }),
    newTab: async (open, options) => {
      needStep('t.newTab'); const wait = await able('awaitTab', '新しいタブの操作')(), name = options?.name ?? '新しいタブ';
      try {
        await open();
        const tab = await until(async () => { const s = await wait.tab(); return s ? { ok: true, value: s } : { ok: false, why: told('新しいタブが開きません') }; }, options);
        front = active = tab; return tabContext(tab, name);
      } finally { await wait.end(); }
    },
    download: async (start, options) => {
      needStep('t.download'); const wait = able('awaitDownload', 'ダウンロードの確認')();
      try {
        await start();
        await until(async () => wait.started() ? { ok: true, value: undefined } : { ok: false, why: told('ダウンロードが始まりません') }, options);
        const { name, bytes } = await until(async () => ({ ok: true, value: await wait.file() }), { timeout: Math.max(options?.timeout ?? 0, DOWNLOAD_MS), noAnswer: told('ダウンロードが終わりません') });
        hooks.onOperation(mask(told(`ダウンロードされた「${name}」を受け取る`))); return { name, bytes, text: (encoding) => new TextDecoder(encoding).decode(bytes) };
      } finally { wait.end(); }
    },
    setColorScheme: (scheme) => op(`配色を、${scheme === 'dark' ? '暗い' : '明るい'}ものに切り替える`, async () => { const go = able('setColorScheme', '配色の切り替え'); if (!['light', 'dark'].includes(scheme)) throw new Error("t.setColorScheme には、'light' か 'dark' を書いてください"); await go(scheme); await gate.sleep(600); }),
    evaluate: (description, fn, arg, options) => run(description, () => able('evaluate', 'ページの中での処理の実行')(fn, arg), options?.timeout),
    evaluateMain: (description, fn, arg, options) => run(description, () => able('evaluateMain', 'メインプロセスでの処理の実行')(fn, arg), options?.timeout),

    see: (target, options) => { const t = normalize(target); return judge('t.see', async () => (await surface.find(t)).length ? undefined : `${describeTarget(t)}が見えません`, options); },
    notSee: (target, options) => { const t = normalize(target); return judge('t.notSee', async () => (await surface.find(t)).length ? `${describeTarget(t)}が、まだ見えています` : undefined, options); },
    seeInView: (target, options) => judgeOne('t.seeInView', target, (f, d) => f.inView && !f.offscreen ? undefined : `${d}の全体が、画面の中に入っていません`, options),
    seeEnabled: (target, options) => judgeOne('t.seeEnabled', target, (f, d) => f.disabled ? `${d}が無効になっています` : undefined, options),
    seeDisabled: (target, options) => judgeOne('t.seeDisabled', target, (f, d) => f.disabled ? undefined : `${d}が無効になっていません`, options),
    seeUrl: async (want, options) => {
      const go = able('location', 'URL の確認'); if (!urlWritten(want)) throw new Error("t.seeUrl には、'/settings' のようなパスか、'https://…' のような URL か、正規表現を書いてください");
      await judge('t.seeUrl', async () => { const now = await go(); return urlMatches(want, now) ? undefined : `URL が「${want}」のはずですが、「${shownUrl(now, o.mask ?? mask)}」です`; }, options);
    },
    seeCount: (target, count, options) => { const t = normalize(target); return judge('t.seeCount', async () => { const n = (await surface.find(t)).length; return n === count ? undefined : `${describeTarget(t)}が ${count} 個のはずですが、${n} 個です`; }, options); },
    async check(description, test, options) {
      needStep('t.check'); if (raw !== o.surface) active = raw; // t.check は、ほかのアプリの確認にも使うので、手前の画面を変えない
      const probe = async () => { checking++; try { return await test(); } finally { checking--; } }, what = told(`「${description}」`);
      await until(async () => { try { return await probe() === true ? { ok: true, value: undefined } : { ok: false, why: `${what}を満たしません` }; } catch (e) { if (e instanceof StopError || e instanceof SkipError) throw e; return { ok: false, why: `${what}を満たしません（${messageOf(e)}）` }; } }, { ...options, noAnswer: `${what}の判定から、答えが返ってきません` });
    },
    // 伏せた値は、別の欄や、一緒に動かすアプリに、形を変えて出ることもある（1234 → 12-34）。そのままの形しか伏せ字にできないので、一度でも伏せたら、実際の値は出さない
    seeValue: (target, value, options) => judgeOne('t.seeValue', target, (f, d) => f.value === value ? undefined : f.secret || hiding ? `${d}の値が、期待と違います（値は伏せています）` : `${d}の値が「${value}」のはずですが、「${f.value ?? ''}」です`, options),
    };
    /** 新しいタブの操作と判定 */
    function tabContext(tab: Surface, name: string): TabContext {
      const at = [label, name].filter(Boolean).join('・');
      return Object.assign(appContext(tab, { url, label: at }), sealed({
        restart: async () => { throw new Error('新しいタブでは、restart を使えません。t.restart か、reload を使ってください'); },
        close: async () => { needStep('close'); await gate.pass(); hooks.onOperation(mask(`［${at}］を閉じる`)); try { await limit(tab, track).close(); } finally { front = active = raw; } },
      }));
    }
    /** 1文字ごとの間。決められていれば、速度の設定に関わらず、そのとおりに空ける */
    async function between(options?: TypeOptions) { if (options?.interval === undefined) return gate.sleep(KEY_MS);
      // 長い間隔でも、止められたらすぐに抜け、文字を入れる道具を元に戻せるようにする
      const over = new AbortController();
      try { await gate.orStop(wait(options.interval, undefined, { signal: AbortSignal.any([over.signal, abort.signal]) })); } catch { throw new StopError(); } finally { over.abort(); }
      await gate.pass();
    }
    function checkInterval({ interval }: TypeOptions = {}) { if (interval !== undefined && !(Number.isFinite(interval) && interval >= 0)) throw new Error('interval には、0 以上の数（ミリ秒）を書いてください'); }
    /** いまカーソルのある欄が、普通の入力欄だと確かめられなければ、値を伏せる */
    async function hideTyped(text: string, secret?: boolean): Promise<boolean> {
      const now = surface.focused && await surface.focused(); const hidden = secret || focusSecret || (now ? now.secret : secret !== false || onSecret); if (hidden) { hiding = true; if (text) secretTexts.add(text); } return hidden;
    }
    return sealed(t);
  }
  const describeWindow = (w: { title?: string; url?: string; nth?: number }) => [w.title !== undefined && `「${w.title}」`, w.url !== undefined && `URL が「${w.url}」`, w.nth !== undefined && `${w.nth + 1} 番目`].filter(Boolean).join('、');
  const nameFiles = (list: string | string[]) => [list].flat().map((f) => `「${path.basename(f)}」`).join('・');
  const files = async (list: string | string[]) => {
    const out = [list].flat().map((f) => path.resolve(o.dir ?? '.', f)); if (!out.length) throw new Error('渡すファイルを書いてください');
    for (const f of out) if (!(await stat(f).catch(() => null))) throw new CheckError(`ファイルがありません: ${f}`); return out;
  };
  // await を付け忘れた操作の例外は、項目の外へ直接出る。操作ごとにも伏せておく
  const sealed = <T extends object>(x: T): T => { for (const [k, f] of Object.entries(x)) if (typeof f === 'function') (x as any)[k] = (...a: unknown[]) => guard(() => (f as Function)(...a)); return x; };

  async function runStep(operation: string, expect: string, body: () => Promise<void> | void, byHand?: number) {
    if (inStep) throw new Error('t.step の中に t.step は書けません');
    if (!operation?.trim() || !expect?.trim()) throw new Error(`${byHand ? 't.byHand' : 't.step'} には、操作と期待する結果の両方を書いてください`);
    if (byHand && o.attended === false) throw new CheckError('画面を出さない実行では、人の操作を待てません。項目に attended: true を書くと、画面を出さない実行では対象外になります');
    await gate.pass();
    inStep = true; patience = byHand;
    hooks.onStep(mask(operation), mask(expect), ++stepIndex, !!byHand);
    try {
      // 人に頼むステップでは、読み終わるのを待たずに見張り始める。先に操作が済むこともある
      assertQuiet(); if (!byHand) await gate.sleep(readingTime(operation + expect));
      // 裏で起きたことのほうが、原因に近い。見た目の判定の失敗は、その後に添える
      try { await body(); } catch (e) { const why = e instanceof StopError || e instanceof SkipError || e instanceof AbortError ? '' : trouble(); throw why && !mask(why).startsWith(mask(messageOf(e))) ? new CheckError(`${why}\nこのときの失敗: ${plainText(messageOf(e), o.mask ?? mask)}`) : e; }
      // 通信の答えは、少し遅れて届く。期待する結果を読む間にも起きていないかを、終わる前に調べる
      assertQuiet(); await gate.sleep(readingTime(expect)); assertQuiet();
    } finally { inStep = false; patience = undefined; }
    gate.stepEnded();
  }

  const main = appContext(o.surface, { url: o.env.url, start: o.start });
  const apps = new Map<string, AppContext>();
  const once = (key: string, make: () => AppContext) => { let c = apps.get(key); if (!c) apps.set(key, c = make()); return c; };

  /** 端末の、アプリの外の操作。できない実行先では、使ったときに知らせる */
  const outside = <T>(text: string, body: (d: Outside) => Promise<T>, quiet = false): Promise<T> => {
    const go = async () => { if (!o.surface.outside) throw new CheckError('t.device は、ios-app と android-app だけで使えます。項目の skipOn に、実行先の名前を書いてください'); return body(limit(o.surface.outside, track)); };
    if (quiet && checking) return go();
    return (async () => { needStep(text); await gate.pass(); hooks.onOperation(mask(text)); active = o.surface; return go(); })();
  };
  const device: DeviceContext = {
    ...sealed({
      home: () => outside('ホーム画面へ戻る', (d) => d.home()),
      open: (id?: string) => outside(id ? `アプリ「${id}」を手前に出す` : 'テスト対象のアプリに戻る', (d) => d.open(id)),
      addFile: (file: string) => outside(`端末に、${nameFiles(file)}を入れる`, async (d) => { const [f] = await files(file); await d.addFile(f); }),
      readFile: (name: string, options?: { group?: string }) => outside(`アプリが保存した「${name}」を読む`, (d) => d.readFile(name, options?.group), true),
    }),
    app: (id, name) => once(`device ${id}`, () => {
      if (!o.surface.outside) throw new CheckError('t.device は、ios-app と android-app だけで使えます。項目の skipOn に、実行先の名前を書いてください');
      const other = appContext(o.surface.outside.app(id), { url: '', label: name ?? (id === 'home' ? 'ホーム画面' : id) }); const no = async () => { throw new Error('t.device.app では、open・restart・reload を使えません。アプリを出すときは t.device.open を使ってください'); };
      return Object.assign(other, { open: no, restart: no, reload: no });
    }),
  };

  const t: TestContext = Object.assign(main, sealed({
    step: (operation: string, expect: string, body: () => Promise<void> | void) => runStep(operation, expect, body),
    byHand: (operation: string, expect: string, body: () => Promise<void> | void, options?: { timeout?: number }) => runStep(operation, expect, body, options?.timeout ?? BY_HAND_MS),
    watch: (ms: number) => gate.sleep(ms),
    skip: async (reason: string) => { live(); if (!reason?.trim()) throw new Error('t.skip には、確かめられない理由を書いてください'); throw new SkipError(reason); },
  }), {
    env: o.env, device,
    app: (name: string) => {
      const x = o.instances?.[name]; if (!x) throw new Error(`t.app の「${name}」は、項目の instances にありません`);
      return once(`app ${name}`, () => appContext(x.surface, { url: x.url, start: x.start, label: name }));
    },
  });
  return { t, guard, secretTexts, unreadable: () => unreadable, active: () => active, end: () => { ended = true; abort.abort(); return withTimeout(Promise.allSettled([...inflight]).then(() => true), 3000, '').catch(() => false); } };
}
