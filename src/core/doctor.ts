import type { Surface } from '../surfaces/surface.js';
import { findConfig, loadConfig } from './load.js';
import { access } from 'node:fs/promises';
import { canControlUi, permissionHints } from '../platform/desktop.js';
import { assertStarts, hasScreen, panelElectron } from '../ui/launch.js';
import { defaultViews, destination, unsupported, type Destination } from './targets.js';

export interface DoctorDeps {
  preflight?(to: Destination, dir: string): Promise<void>;
  /** 操作パネルに使う Electron を確かめます */
  panel?(dir: string, given?: string): Promise<void>;
  log(line: string): void;
  problem(e: unknown, prefix: string): void;
  /** 「アクセシビリティ」の権限があるかを確かめます */
  canControl?(): Promise<boolean>;
  cwd?: string;
  /** 操作パネルを開ける画面があるか */
  screen?: boolean;
}
const check = async (to: Destination, dir: string) => { const s: Surface = to.create(dir); await s.preflight(); };
/** 権限がなくても始められるが、ウィンドウがはみ出していると、動かせずに中止する実行先 */
const MOVES_DEVICE = ['ios', 'ios-app', 'android-app'];
const checkPanel = async (dir: string, given?: string) => {
  // 画面がなければ、パネルは使わない。本体のダウンロードも、OS の部品も要らない。設定に書いた場所の誤りだけを確かめる。書かれた本体は、作りによっては、確かめるだけでアプリが開くので、動かさない
  const screen = hasScreen(); if (!screen && !given) return;
  const electron = await panelElectron(dir, given); await access(electron); if (screen && !given) await assertStarts(electron);
};
/** 準備を確かめ、終了コードを返します。導入した直後にも使うので、設定ファイルがなくても、ウェブの表示方法を確かめます。 */
export async function runDoctor(configPath: string | undefined, { preflight = check, panel = checkPanel, log, problem, cwd, canControl, screen = hasScreen() }: DoctorDeps): Promise<number> {
  const found = configPath || await findConfig(undefined, cwd) ? await loadConfig(configPath, cwd) : undefined;
  const config = found?.config; const web = { app: 'dev' as const, view: 'pc' as const };
  const all = config?.targets ? Object.keys(config.targets).map((target) => destination(config, { ...web, target }))
    : (config?.views ?? defaultViews()).map((view) => destination({ ...config!, targets: undefined }, { ...web, view }));
  let bad = 0, ran = 0, noPanel = false, controls: Promise<boolean> | undefined; const dir = found?.dir ?? cwd ?? process.cwd(), controllable = canControl ?? (() => canControlUi(dir));
  try { await panel(dir, config?.electron); log(screen ? '○ 操作パネル' : '－ 操作パネル: 画面がないため、開けません。画面を出さない実行（--headless）なら動かせます'); } catch (e) { noPanel = true; problem(e, '× 操作パネル: '); }
  for (const to of all) {
    // ほかの OS のための実行先は、直すところがない
    const never = to.target && unsupported(to.target.kind); if (never) { log(`－ ${to.title}: ${never}`); continue; }
    ran++;
    try { await preflight(to, dir); log(`○ ${to.title}`); }
    catch (e) { bad++; problem(e, `× ${to.title}: `); continue; }
    // 実行のときは、はみ出したときに初めて気づき、起動を待った後に中止になる。先に知らせる
    if (MOVES_DEVICE.includes(to.view) && !await (controls ??= controllable().catch(() => true))) {
      log('  ! 「アクセシビリティ」の権限がありません。ウィンドウが画面からはみ出していると、自動では動かせず、中止します（手で動かせば続けられます）');
      for (const h of permissionHints('accessibility')) log(`    - ${h}`);
    }
  }
  if (config) return bad || noPanel ? 1 : 0;
  log('\n設定ファイルはまだありません。確かめたのは、ウェブアプリに使う表示方法だけです。使わないものの × は、そのままでかまいません。\nElectron・Capacitor・Tauri などのアプリは、設定に targets を書いてから、もう一度確かめてください（npx anomalyhunt guide targets）。\n次にすること: npx anomalyhunt guide を読んで、設定とシナリオを書く');
  return bad === ran || noPanel ? 1 : 0;
}
