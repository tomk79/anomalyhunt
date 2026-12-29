import type { ViewKind } from '../types.js';
import type { Surface } from '../surfaces/surface.js';
import { findConfig, loadConfig } from './load.js';
import { access } from 'node:fs/promises';
import { canControlUi, permissionHints } from '../platform/mac.js';
import { panelElectron } from '../ui/launch.js';
import { destination, VIEWS, type Destination } from './targets.js';

export interface DoctorDeps {
  preflight?(to: Destination, dir: string): Promise<void>;
  /** 操作パネルに使う Electron を確かめます */
  panel?(dir: string, given?: string): Promise<void>;
  log(line: string): void;
  problem(e: unknown, prefix: string): void;
  /** 「アクセシビリティ」の権限があるかを確かめます */
  canControl?(): Promise<boolean>;
  cwd?: string;
}
const check = async (to: Destination, dir: string) => { const s: Surface = to.create(dir); await s.preflight(); };
/** 権限がなくても始められるが、ウィンドウがはみ出していると、動かせずに中止する実行先 */
const MOVES_DEVICE = ['ios', 'ios-app', 'android-app'];
const checkPanel = async (dir: string, given?: string) => { await access(await panelElectron(dir, given)); };
/** 準備を確かめ、終了コードを返します。導入した直後にも使うので、設定ファイルがなくても、ウェブの表示方法を確かめます。 */
export async function runDoctor(configPath: string | undefined, { preflight = check, panel = checkPanel, log, problem, cwd, canControl = canControlUi }: DoctorDeps): Promise<number> {
  const found = configPath || await findConfig(undefined, cwd) ? await loadConfig(configPath, cwd) : undefined;
  const config = found?.config; const web = { app: 'dev' as const, view: 'pc' as const };
  const all = config?.targets ? Object.keys(config.targets).map((target) => destination(config, { ...web, target }))
    : (config?.views ?? Object.keys(VIEWS) as ViewKind[]).map((view) => destination({ ...config!, targets: undefined }, { ...web, view }));
  let bad = 0, noPanel = false, controls: Promise<boolean> | undefined; const dir = found?.dir ?? cwd ?? process.cwd();
  try { await panel(dir, config?.electron); log('○ 操作パネル'); } catch (e) { noPanel = true; problem(e, '× 操作パネル: '); }
  for (const to of all) {
    try { await preflight(to, dir); log(`○ ${to.title}`); }
    catch (e) { bad++; problem(e, `× ${to.title}: `); continue; }
    // 実行のときは、はみ出したときに初めて気づき、起動を待った後に中止になる。先に知らせる
    if (MOVES_DEVICE.includes(to.view) && !await (controls ??= canControl().catch(() => true))) {
      log('  ! 「アクセシビリティ」の権限がありません。ウィンドウが画面からはみ出していると、自動では動かせず、中止します（手で動かせば続けられます）');
      for (const h of permissionHints('accessibility')) log(`    - ${h}`);
    }
  }
  if (config) return bad || noPanel ? 1 : 0;
  log('\n設定ファイルはまだありません。確かめたのは、ウェブアプリに使う表示方法だけです。使わないものの × は、そのままでかまいません。\nElectron・Capacitor・Tauri などのアプリは、設定に targets を書いてから、もう一度確かめてください（npx anomalyhunt guide targets）。\n次にすること: npx anomalyhunt guide を読んで、設定とシナリオを書く');
  return bad === all.length || noPanel ? 1 : 0;
}
