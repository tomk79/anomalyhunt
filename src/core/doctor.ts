import type { ViewKind } from '../types.js';
import type { Surface } from '../surfaces/surface.js';
import { findConfig, loadConfig } from './load.js';
import { access } from 'node:fs/promises';
import { panelElectron } from '../ui/launch.js';
import { destination, VIEWS, type Destination } from './targets.js';

export interface DoctorDeps {
  preflight?(to: Destination, dir: string): Promise<void>;
  /** 操作パネルに使う Electron を確かめます */
  panel?(dir: string, given?: string): Promise<void>;
  log(line: string): void;
  problem(e: unknown, prefix: string): void;
  cwd?: string;
}
const check = async (to: Destination, dir: string) => { const s: Surface = to.create(dir); await s.preflight(); };
const checkPanel = async (dir: string, given?: string) => { await access(await panelElectron(dir, given)); };
/** 準備を確かめ、終了コードを返します。導入した直後にも使うので、設定ファイルがなくても、ウェブの表示方法を確かめます。 */
export async function runDoctor(configPath: string | undefined, { preflight = check, panel = checkPanel, log, problem, cwd }: DoctorDeps): Promise<number> {
  const found = configPath || await findConfig(undefined, cwd) ? await loadConfig(configPath, cwd) : undefined;
  const config = found?.config; const web = { app: 'dev' as const, view: 'pc' as const };
  const all = config?.targets ? Object.keys(config.targets).map((target) => destination(config, { ...web, target }))
    : (config?.views ?? Object.keys(VIEWS) as ViewKind[]).map((view) => destination({ ...config!, targets: undefined }, { ...web, view }));
  let bad = 0, noPanel = false; const dir = found?.dir ?? cwd ?? process.cwd();
  try { await panel(dir, config?.electron); log('○ 操作パネル'); } catch (e) { noPanel = true; problem(e, '× 操作パネル: '); }
  for (const to of all) {
    try { await preflight(to, dir); log(`○ ${to.title}`); }
    catch (e) { bad++; problem(e, `× ${to.title}: `); }
  }
  if (config) return bad || noPanel ? 1 : 0;
  log('\n設定ファイルはまだありません。確かめたのは、ウェブアプリに使う表示方法だけです。使わないものの × は、そのままでかまいません。\nElectron・Capacitor・Tauri などのアプリは、設定に targets を書いてから、もう一度確かめてください（npx anomalyhunt guide targets）。\n次にすること: npx anomalyhunt guide を読んで、設定とシナリオを書く');
  return bad === all.length || noPanel ? 1 : 0;
}
