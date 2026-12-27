import type { ViewKind } from '../types.js';
import { findConfig, loadConfig, VIEWS } from './load.js';

export interface DoctorDeps {
  preflight(view: ViewKind): Promise<void>;
  log(line: string): void;
  problem(e: unknown, prefix: string): void;
  cwd?: string;
}
/** 準備を確かめ、終了コードを返します。導入した直後にも使うので、設定ファイルがなくても、すべての表示方法を確かめます。 */
export async function runDoctor(configPath: string | undefined, { preflight, log, problem, cwd }: DoctorDeps): Promise<number> {
  const config = configPath || await findConfig(undefined, cwd) ? (await loadConfig(configPath, cwd)).config : undefined;
  const views = config?.views ?? (Object.keys(VIEWS) as ViewKind[]);
  let bad = 0;
  for (const v of views) {
    try { await preflight(v); log(`○ ${VIEWS[v]}`); }
    catch (e) { bad++; problem(e, `× ${VIEWS[v]}: `); }
  }
  if (config) return bad ? 1 : 0;
  log('\n設定ファイルはまだありません。使わない表示方法の × は、そのままでかまいません。\n次にすること: npx anomalyhunt guide を読んで、設定とシナリオを書く');
  return bad === views.length ? 1 : 0;
}
