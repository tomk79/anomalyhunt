import type { Category, Config, Item } from './types.js';

export const defineConfig = (config: Config): Config => config;

/** カテゴリ。眺める時間で3分程度を目安にまとめます。 */
export function category(id: string, title: string, items: Item[]): Category {
  if (!/^\d+$/.test(id)) throw new Error(`カテゴリの番号は '1' のような数字で書いてください: ${JSON.stringify(id)}`);
  for (const i of items) {
    if (!i.id.startsWith(`${id}-`)) throw new Error(`項目 ${i.id} は、カテゴリ ${id} の中なので '${id}-…' にしてください`);
  }
  return { id, title, items };
}

type ItemOptions = Partial<Pick<Item, 'start' | 'prepare' | 'skipOn' | 'launch' | 'browser' | 'instances' | 'manual' | 'attended'>>;
/** 項目。単独でも実行できるように、ほかの項目の結果に頼らずに書きます。 */
export function item(id: string, title: string, run: Item['run']): Item;
export function item(id: string, title: string, options: ItemOptions, run: Item['run']): Item;
export function item(id: string, title: string, a: ItemOptions | Item['run'], b?: Item['run']): Item {
  if (!/^\d+-\d+$/.test(id)) throw new Error(`項番は '4-1' の形で書いてください: ${JSON.stringify(id)}`);
  const options = typeof a === 'function' ? {} : a;
  const run = typeof a === 'function' ? a : b;
  if (!run) throw new Error(`項目 ${id} に中身がありません`);
  // 名前は、保存先のフォルダの名前にもなる
  for (const name of Object.keys(options.instances ?? {})) if (!/^[\p{L}\p{N}_-]+$/u.test(name)) throw new Error(`項目 ${id} の instances の名前には、文字・数字・_・- だけを使ってください: ${JSON.stringify(name)}`);
  return { start: '/', skipOn: [], ...options, id, title, run };
}
