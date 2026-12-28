import { access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Category, Config, Item } from '../types.js';
import { AbortError, messageOf } from './errors.js';
import { checkTargets } from './targets.js';

export interface Project { dir: string; config: Config; categories: Category[] }

async function load(file: string): Promise<any> {
  try { return (await import(pathToFileURL(file).href)).default; }
  catch (e) { throw new AbortError(`${file} を読み込めません: ${messageOf(e)}`); }
}
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });

/** 設定ファイルの場所。まだ書かれていなければ undefined */
export async function findConfig(configPath?: string, cwd = process.cwd()): Promise<string | undefined> {
  const names = configPath ? [configPath] : ['anomalyhunt.config.mjs', 'anomalyhunt.config.js', 'anomalyhunt.config.mts', 'anomalyhunt.config.ts'];
  for (const n of names) { const f = path.resolve(cwd, n); if (await access(f).then(() => true, () => false)) return f; }
  return undefined;
}

/** 設定だけを読みます。シナリオがまだなくても使えます。 */
export async function loadConfig(configPath?: string, cwd = process.cwd()): Promise<{ dir: string; config: Config }> {
  const file = await findConfig(configPath, cwd);
  if (!file) throw new AbortError(configPath ? `設定ファイルがありません: ${path.resolve(cwd, configPath)}` : 'anomalyhunt.config.mjs が見つかりません', ['書き方: npx anomalyhunt guide', 'AI エージェントに頼むとき: 「npx anomalyhunt guide で表示される説明書を読んで、このプロジェクトの異変探しテストを作ってください」']);
  const dir = path.dirname(file);
  const config = await load(file) as Config;
  if (!config?.name) throw new AbortError('設定に name がありません');
  if (!config.targets && !config.app?.dev && !config.app?.built) throw new AbortError('設定の app に、dev か built のどちらかを書いてください', ['Electron・Capacitor・Tauri などのアプリは、targets に書きます: npx anomalyhunt guide targets']);
  for (const [mode, a] of Object.entries(config.app ?? {})) if (!a?.command || !URL.canParse(a.url)) throw new AbortError(`設定の app.${mode} に、command と url を書いてください`);
  checkTargets(config);
  if (typeof config.storage?.open !== 'function' && !(config.targets && Object.values(config.targets).every((t) => typeof t.storage?.open === 'function'))) throw new AbortError('設定に storage がないため、中止しました', ['アプリが普段のデータに書き込まないように、テスト専用の保存先を fileStorage・customStorage・browserStorage・appStorage のどれかで書いてください', '書き方: npx anomalyhunt guide storage'], 'safety');
  for (const [name, modes] of Object.entries(config.services ?? {})) {
    if (!Object.keys(modes).length) throw new AbortError(`外部サービス ${name} に、選べるものがありません`);
    for (const [m, s] of Object.entries(modes)) if (s.start && (!s.replaces || !s.notCovered)) throw new AbortError(`外部サービス ${name}.${m} はスタブなので、replaces（置き換えた範囲）と notCovered（確かめられないこと）を書いてください`);
  }
  return { dir, config };
}

export async function loadProject(configPath?: string, cwd = process.cwd()): Promise<Project> {
  const { dir, config } = await loadConfig(configPath, cwd);
  const hints = ['書き方: npx anomalyhunt guide scenarios'];
  const folder = path.resolve(dir, config.scenarios ?? './anomalyhunt');
  const files = (await readdir(folder).catch(() => { throw new AbortError(`シナリオのフォルダがありません: ${folder}`, hints); })).filter((f) => /\.scenario\.m?[jt]s$/.test(f)).sort();
  const categories: Category[] = [];
  for (const f of files) {
    const c = await load(path.join(folder, f)) as Category;
    if (!c?.id || !Array.isArray(c.items)) throw new AbortError(`${f} は、category(…) を export default してください`);
    if (categories.some((x) => x.id === c.id)) throw new AbortError(`カテゴリ ${c.id} が重なっています（${f}）`);
    const ids = c.items.map((i) => i.id); const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dup) throw new AbortError(`項番 ${dup} が重なっています（${f}）`);
    categories.push({ ...c, items: [...c.items].sort(byId) });
  }
  if (!categories.length) throw new AbortError(`シナリオがありません: ${folder}/*.scenario.mjs`, hints);
  return { dir, config, categories: categories.sort(byId) };
}

/** 前に付いた 0 の違いをなくします（'03-01' と '3-1' を同じとみなす） */
const plain = (id: string) => id.split('-').map((p) => /^\d+$/.test(p) ? String(Number(p)) : p).join('-');
/** 書いたとおりの番号を先に探し、なければ、0 の付き方だけが違うものを探します */
function pick<T extends { id: string }>(list: T[], s: string): T | undefined {
  const same = list.find((x) => x.id === s); if (same) return same;
  const near = list.filter((x) => plain(x.id) === plain(s)); if (near.length > 1) throw new AbortError(`「${s}」に当たるものが ${near.length} 個あります（${near.map((x) => x.id).join('・')}）`, ['一覧にあるとおりの番号を書いてください: npx anomalyhunt list']);
  return near[0];
}
/** 'all'・'4'・'4-1' を、実行する項目に直します。manual の項目は、項番で指定したときだけ含めます。 */
export function selectItems(categories: Category[], selectors: string[]): Item[] {
  const all = categories.flatMap((c) => c.items), auto = all.filter((i) => !i.manual);
  if (!selectors.length || selectors.includes('all')) { if (!auto.length) throw new AbortError('全件に含める項目がありません（どれも manual です）', ['項番を指定して実行してください']); return auto; }
  const picked = new Set<Item>();
  for (const s of selectors) {
    const category = pick(categories, s), one = category ? undefined : pick(all, s); const hit = category ? category.items.filter((i) => !i.manual) : one ? [one] : [];
    if (category?.items.length && !hit.length) throw new AbortError(`カテゴリ ${category.id} の項目は、どれも manual です`, [`項番を指定して実行してください: ${category.items.map((i) => i.id).join('・')}`]);
    if (!hit.length) throw new AbortError(`「${s}」に当たるカテゴリか項目がありません`, ['一覧: npx anomalyhunt list']);
    hit.forEach((i) => picked.add(i));
  }
  return all.filter((i) => picked.has(i));
}

/** 対応表の抜けを探します。errors は直すべきもの、warnings は確かめるとよいもの。 */
export function checkFeatures({ config, categories }: Project): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const ids = new Set(categories.flatMap((c) => c.items.map((i) => i.id))); const used = new Set<string>();
  if (!config.features?.length) errors.push('設定に features（機能の一覧と、テスト項目の対応表）がありません');
  for (const f of config.features ?? []) {
    if (!f.items?.length && !f.notTested?.trim()) errors.push(`「${f.feature}」に、items か notTested（テストしない理由）を書いてください`);
    if (f.items?.length && !f.spec) warnings.push(`「${f.feature}」に、spec（期待する結果の根拠）がありません`);
    for (const id of f.items ?? []) { used.add(id); if (!ids.has(id)) errors.push(`「${f.feature}」が指す項目 ${id} がありません`); }
  }
  for (const id of ids) if (!used.has(id)) errors.push(`項目 ${id} が、対応表のどの機能にも載っていません`);
  const names = config.targets ? [...Object.keys(config.targets), 'pc', 'mobile', 'ios', 'electron', 'mac-app', 'ios-app', 'android-app'] : ['pc', 'mobile', 'ios'];
  for (const c of categories) for (const i of c.items) for (const s of i.skipOn) if (!names.includes(s)) errors.push(`項目 ${i.id} の skipOn にある「${s}」は、実行先にも表示方法にもありません`);
  for (const c of categories) for (const i of c.items) if (/\bcss\s*:/.test(i.run.toString())) warnings.push(`項目 ${i.id} は css で対象を指しています。ウェブ以外では動きません`);
  for (const c of categories) for (const i of c.items) { const [name] = /\.evaluate(Main)?\s*\(/.exec(i.run.toString()) ?? []; if (name) warnings.push(`項目 ${i.id} は t${name.replace(/\s*\($/, '')} で処理を直接動かしています。画面の操作で同じことができないかを確かめてください`); }
  return { errors, warnings };
}
