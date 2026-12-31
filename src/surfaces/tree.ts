import type { Rect } from '../types.js';
import { CheckError } from '../core/errors.js';
import type { Found, SurfaceTarget } from './surface.js';

/** 画面にある部品の木。iOS・Android・macOS の操作役（native/）が、同じ形で返します。 */
export interface UiNode {
  role: string; name: string; id: string;
  /** 左上の x・y と、幅・高さ */
  rect: [number, number, number, number];
  enabled: boolean; focused?: boolean; selected?: boolean;
  /** 選択欄の一覧など、ウィンドウとは別に、手前に開いた面。外側の区画には切り取られない */
  floating?: boolean;
  /** 重なったダイアログのうち、いちばん手前のもの。並び順が分かる OS だけが付ける */
  front?: boolean;
  value?: string; text?: string; label?: string; placeholder?: string; secret?: boolean;
  /** macOS の操作役が、対象を指し直すための道順 */
  path?: number[];
  package?: string;
  /** はみ出した中身を切り取る、スクロールの区画 */
  clips?: boolean;
  /** 横に送れる一覧。Android は、横に隠れている中身を部品として伝えない */
  sideways?: boolean;
  /** iOS の入力欄。画面にある入力欄の何番目か、全部でいくつか */
  order?: [number, number];
  /** iOS の入力欄で、値がプレースホルダーと同じため、空かどうかを区別できない */
  vague?: boolean;
  children: UiNode[];
}
interface Entry { n: UiNode; parent?: Entry; root: number }

export const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const PRESSABLE = ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'option', 'switch'];
const FIELDS = ['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider'];
/** 名前がなければ、中の文字を名前とみなす役割 */
const NAMED_BY_CONTENT = [...PRESSABLE, 'listitem', 'heading', 'dialog'];
const CHECKABLE = ['checkbox', 'radio', 'switch'];
const box = ({ rect: [x, y, width, height] }: UiNode): Rect => ({ x, y, width, height });
export const solid = (n: UiNode) => n.rect[2] >= 1 && n.rect[3] >= 1;

function flatten(roots: UiNode[]): Entry[] {
  const out: Entry[] = [];
  // 文字入力のキーボードは製品の画面ではないので、中を探さない
  const go = (n: UiNode, root: number, parent?: Entry) => { const e = { n, parent, root }; out.push(e); if (n.role !== 'keyboard') for (const c of n.children) go(c, root, e); };
  roots.forEach((r, i) => go(r, i));
  return out;
}
const HOLDERS = ['', 'list', 'listitem', 'navigation', 'dialog'];
/** React Native は、親子を平らにして渡す。中身のない入れ物のすぐ後ろに、その中身が並ぶので、位置を見て入れ物の中へ戻す */
export function nest(n: UiNode): UiNode {
  const out: UiNode[] = []; let holder: UiNode | undefined;
  for (const c of n.children) {
    if (holder && inside(c, holder)) { holder.children.push(c); continue; }
    out.push(c); holder = !c.children.length && !c.name && !c.text && (c.id || c.role) && HOLDERS.includes(c.role) && solid(c) ? c : undefined;
  }
  n.children = out; out.forEach(nest); return n;
}
const inside = ({ rect: [x, y, w, h] }: UiNode, { rect: [X, Y, W, H] }: UiNode) => x >= X - 1 && y >= Y - 1 && x + w <= X + W + 1 && y + h <= Y + H + 1;
/** 自分と中身の文字。親が子の文字を繰り返して名乗ることがあるので、重ねない */
export function textOf(n: UiNode): string {
  if (n.role === 'keyboard') return '';
  const own = solid(n) ? norm([n.name, n.text !== n.name ? n.text : ''].filter(Boolean).join(' ')) : '';
  const inner = n.children.map(textOf).filter(Boolean).join(' ');
  return !own ? norm(inner) : !inner || own.includes(inner) ? own : inner.includes(own) ? norm(inner) : norm(`${own} ${inner}`);
}
const nameOf = (n: UiNode) => norm(n.name) || norm(n.label) || (NAMED_BY_CONTENT.includes(n.role) ? textOf(n) : norm(n.placeholder));
const labelOf = (n: UiNode) => norm(n.label) || norm(n.name);
const prefer = (es: Entry[], get: (n: UiNode) => string, want: string, only = false) => { const w = norm(want); const exact = es.filter((e) => get(e.n) === w); return exact.length || only ? exact : es.filter((e) => w && get(e.n).includes(w)); };
const above = (e: Entry, test: (a: Entry) => boolean) => { for (let p = e.parent; p; p = p.parent) if (test(p)) return true; return false; };
/** OS によって呼び名が違うものを、同じとみなす。iOS は、見出しを文字として、ウェブのチェックボックスをスイッチとして伝える */
const sameRole = (have: string, want: string) => have === want || (want === 'checkbox' && have === 'switch') || (want === 'switch' && have === 'checkbox');

function byText(es: Entry[], want: string, only = false): Entry[] {
  const w = norm(want); const hit = new Set(es.filter((e) => { const s = textOf(e.n); return only ? s === w : s.includes(w); }));
  // いちばん内側だけを残す。間に、大きさのない入れ物が挟まることもある
  const outer = new Set<Entry>(); for (const e of hit) for (let p = e.parent; p; p = p.parent) outer.add(p);
  return [...hit].filter((e) => !outer.has(e));
}
function search(all: Entry[], t: SurfaceTarget): Entry[] {
  let es = all.filter((e) => solid(e.n));
  if ('any' in t) {
    const named = outermost(es.filter((e) => PRESSABLE.includes(e.n.role) && nameOf(e.n) === norm(t.any)));
    return named.length ? named : prefer(byText(es, t.any), textOf, t.any);
  }
  if (t.css !== undefined) throw new CheckError('css は、ウェブの画面だけで使えます。role・name・label・text・testId で指してください');
  if (t.frame !== undefined) throw new CheckError('frame は、ウェブと Electron だけで使えます');
  if (t.within) { const areas = new Set(search(all, t.within)); es = es.filter((e) => above(e, (a) => areas.has(a))); }
  if (t.testId !== undefined) es = es.filter((e) => e.n.id === t.testId);
  if (t.role) {
    const hit = es.filter((e) => sameRole(e.n.role, t.role!));
    es = hit.length || t.role !== 'heading' ? hit : es.filter((e) => e.n.role === 'text');
  }
  if (t.label !== undefined) {
    const fields = es.filter((e) => FIELDS.includes(e.n.role)); const l = prefer(fields, labelOf, t.label, t.exact);
    es = l.length ? l : prefer(fields, (n) => norm(n.placeholder), t.label, t.exact);
  }
  if (t.name !== undefined) es = prefer(es, nameOf, t.name, t.exact);
  if (t.text !== undefined) es = t.role || t.testId ? es.filter((e) => t.exact ? textOf(e.n) === norm(t.text) : textOf(e.n).includes(norm(t.text))) : byText(es, t.text, t.exact);
  es = outermost(es);
  return t.nth !== undefined ? es.slice(t.nth, t.nth + 1) : es;
}
/** 同じ役割と名前で入れ子になったものは、外側の1つにまとめる */
const outermost = (es: Entry[]) => { const set = new Set(es); return es.filter((e) => !above(e, (a) => set.has(a) && a.n.role === e.n.role && nameOf(a.n) === nameOf(e.n))); };

export const valueOf = (n: UiNode): string | undefined => {
  if (n.secret) return undefined;
  if (CHECKABLE.includes(n.role)) return n.value === undefined ? undefined : String(['1', 'true'].includes(n.value));
  if (['textbox', 'searchbox'].includes(n.role)) return n.value ?? '';
  return n.value;
};
/** 手前で開いているダイアログ。あれば、その外のものは押せない */
function modal(all: Entry[]): Entry | undefined {
  const open = all.filter((e) => e.n.role === 'dialog' && solid(e.n)), front = open.find((e) => e.n.front);
  // 手前のダイアログが分かるときは、その中のもの（画面の中のダイアログなど）まで。分からなければ、後から出てくるものほど手前とみなす
  return open.filter((e) => !front || e === front || above(e, (a) => a === front)).at(-1);
}

/** 縦か横の1方向で、画面の中に収まっているか。画面より大きいものは、真ん中が見えていればよい */
export const within = (at: number, size: number, from: number, length: number) => size > length ? at + size / 2 >= from && at + size / 2 <= from + length : at >= from - 1 && at + size <= from + length + 1;
const keyboardOf = (all: Entry[]) => all.find((e) => e.n.role === 'keyboard' && e.n.rect[3] > 100)?.n.rect;
/** キーボードに隠れていない、画面の範囲 */
export function openArea(roots: UiNode[]): UiNode['rect'] {
  if (!roots.length) throw new CheckError('アプリの画面がありません');
  const [x, y, w, h] = roots[0].rect, k = keyboardOf(flatten(roots)); return [x, y, w, k && k[1] > y + 100 ? Math.min(h, k[1] - y) : h];
}
/** 上下に travel だけ送るときの、始める位置。複数行の入力欄の上から始めると、その欄の中だけが動くので、避ける */
export function clearStart(roots: UiNode[], [x, y, w, h]: UiNode['rect'], travel: number, /** できれば、この横の位置から */ prefer?: number, /** できれば、ここは避ける。内側のスクロールの区画など */ avoid?: UiNode['rect']): { x: number; y: number } {
  const tall = flatten(roots).map((e) => e.n).filter((n) => n.role === 'textbox' && n.rect[3] > w * 0.1);
  const inside = ([l, t, ww, hh]: UiNode['rect'], c: number, at: number) => c >= l && c <= l + ww && at >= t && at <= t + hh;
  const usual = y + h / 2 - travel / 2, ok = (at: number) => at >= y + h * 0.1 && at <= y + h * 0.9; // 端から始めると、OS の操作になる
  const heights = [usual, ...Array.from({ length: 17 }, (_, i) => y + h * (0.1 + i * 0.05)).filter((at) => ok(at) && ok(at + travel)).sort((a, b) => Math.abs(a - usual) - Math.abs(b - usual))];
  for (const skip of avoid ? [avoid, undefined] : [undefined]) for (const at of heights) for (const c of [...(prefer !== undefined && prefer > x + w * 0.02 && prefer < x + w * 0.98 ? [prefer] : []), ...[0.5, 0.25, 0.75, 0.02, 0.98].map((k) => x + w * k)]) if (!tall.some((n) => inside(n.rect, c, at)) && !(skip && inside(skip, c, at))) return { x: c, y: at };
  return { x: x + w / 2, y: usual };
}
export interface TreeFound extends Found {
  node: UiNode;
  /** 対象を切り取りうる区画。外側から順 */
  clips: UiNode['rect'][];
  /** ウェブの画面で、真ん中が親の範囲の外にあるとき、その親。切り取られているのか、はみ出して見えているのかは、部品の木だけでは分からない */
  outside?: { clip: UiNode['rect']; /** macOS の操作役に渡す、その親までの道順 */ path?: number[] };
}
export function overlap([a, b, c, d]: UiNode['rect'], [x, y, w, h]: UiNode['rect']): UiNode['rect'] | undefined {
  const l = Math.max(a, x), t = Math.max(b, y), r = Math.min(a + c, x + w), u = Math.min(b + d, y + h); return r - l >= 1 && u - t >= 1 ? [l, t, r - l, u - t] : undefined;
}
/** 画面が動いたかどうかを見分けるための、中身の写し。文字も位置も同じページが続くことがあるので、識別子も含める */
export const signature = (roots: UiNode[]) => JSON.stringify(flatten(roots).map(({ n }) => [n.id, n.name, n.text, n.value, n.rect]));
export function findInTree(roots: UiNode[], target: SurfaceTarget): TreeFound[] {
  const all = flatten(roots); const dialog = modal(all);
  const k = keyboardOf(all), keyboard = k && { x: k[0], y: k[1], width: k[2], height: k[3] };
  return search(all, target).map((e) => {
    // iOS の切り替えは、文字を含む行の中に本体がある。行の真ん中を押しても切り替わらない
    const inner = CHECKABLE.includes(e.n.role) ? all.find((x) => x !== e && solid(x.n) && CHECKABLE.includes(x.n.role) && above(x, (a) => a === e)) : undefined;
    const rect = box((inner ?? e).n); const clips: UiNode['rect'][] = []; let outside: TreeFound['outside']; const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    let base = roots[e.root].rect;
    for (let p = e.parent; p; p = p.parent) {
      if (p.n.floating && solid(p.n)) { base = p.n.rect; break; }
      if (p.n.clips && solid(p.n)) clips.unshift(p.n.rect);
      const [x, y, w, h] = p.n.rect; if (!outside && solid(p.n) && above(p, (a) => a.n.role === 'webview') && (cx < x || cx > x + w || cy < y || cy > y + h)) outside = { clip: p.n.rect, path: p.n.path };
    }
    const view = clips.reduce<UiNode['rect'] | undefined>((a, b) => a && overlap(a, b), base);
    const apart = dialog && e !== dialog && !above(e, (a) => a === dialog);
    const behind = keyboard && cy > keyboard.y && cy < keyboard.y + keyboard.height && cx > keyboard.x && cx < keyboard.x + keyboard.width;
    return { node: e.n, rect, clips, outside, disabled: !e.n.enabled, secret: e.n.secret, value: valueOf(e.n),
      offscreen: !view || cx < view[0] || cx > view[0] + view[2] || cy < view[1] || cy > view[1] + view[3],
      inView: !!view && within(rect.x, rect.width, view[0], view[2]) && within(rect.y, rect.height, view[1], view[3]),
      coveredBy: apart ? `ダイアログ「${textOf(dialog.n).slice(0, 30)}」` : behind ? '文字入力のキーボード' : undefined };
  });
}

/** 伏せる値が見えているか。キーボードの変換や予測の候補は読めないことがあるので、出ている間は、見えているとみなす。表記の違いを除いて比べる（ウェブの画面の in-page.ts と同じ考え方） */
/** ウェブの画面の中で、ダイアログが開いているか。WebKit は、開いている間、その後ろを部品として伝えない。
 * 大きさのない入れ物の中に、中身だけを固定して表示する作りもあるので、中身の大きさも見る */
export const webDialog = (roots: UiNode[]) => { const all = flatten(roots); const shown = (n: UiNode): boolean => solid(n) || n.children.some(shown); return all.some((e) => e.n.role === 'dialog' && shown(e.n) && above(e, (a) => a.n.role === 'webview')); };
export function showsInTree(roots: UiNode[], texts: string[]): boolean {
  const base = (x: string) => x.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu, ''); const bare = (x: string) => base(x).replace(/[\p{P}\p{S}]/gu, '');
  const has = (text: string, part: string) => !!part && text.includes(part);
  const whole = (x: string) => texts.some((s) => has(base(x), base(s)) || has(bare(x), bare(s)));
  const partly = (x: string) => whole(x) || texts.some((s) => has(base(s), base(x)) || has(bare(s), bare(x)));
  return flatten(roots).some(({ n }) => n.role === 'keyboard' || whole(textOf(n)) || whole(n.placeholder ?? '') || (!n.secret && (FIELDS.includes(n.role) && !CHECKABLE.includes(n.role) ? partly(n.value ?? '') : whole(n.value ?? ''))));
}
