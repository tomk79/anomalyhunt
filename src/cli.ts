#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { AppMode, ViewKind } from './types.js';
import { AbortError, StopError, messageOf } from './core/errors.js';
import { readGuide } from './core/guide.js';
import { checkFeatures, findConfig, loadConfig, loadProject, selectItems, VIEWS } from './core/load.js';
import { ChromiumSurface } from './surfaces/chromium.js';
import { createDedicatedDevice, IosSimulatorSurface } from './surfaces/ios-simulator.js';
import { Session } from './session.js';
import { launchUi } from './ui/launch.js';

const HELP = `使い方: anomalyhunt [対象] [オプション]

  anomalyhunt                 操作パネルを開く
  anomalyhunt all             全件を実行する
  anomalyhunt 4               カテゴリ 4 を実行する
  anomalyhunt 4-1             項目 4-1 だけを実行する

  anomalyhunt list            項目の一覧
  anomalyhunt check           シナリオと対応表の抜けを確かめる
  anomalyhunt doctor          必要な準備と権限を確かめる
  anomalyhunt simulator create  専用の iOS シミュレーターを作る
  anomalyhunt guide           説明書を表示する。シナリオを書く人（エージェント）は、最初に読む
  anomalyhunt guide 話題      話題ごとの説明書: scenarios・coverage・storage・stubs・sample

オプション:
  --app dev|built             アプリの起動方法
  --view pc|mobile|ios        ウェブの表示方法
  --service 名前=種類          外部サービスの切り替え（複数可）
  --speed 0.5|1|2|4           速度
  --config ファイル            設定ファイル
  --exit                      すべて終わるか、失敗・中止したら閉じる`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    app: { type: 'string' }, view: { type: 'string' }, service: { type: 'string', multiple: true }, speed: { type: 'string' },
    config: { type: 'string' }, exit: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } });
  if (values.help) { console.log(HELP); return 0; }
  if (values.version) { console.log(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version); return 0; }
  const [name, sub] = positionals;
  if (name === 'guide') { await print(await readGuide(sub)); return 0; } // 書くだけなら、macOS でなくてもできる
  if (process.platform !== 'darwin') throw new AbortError('この版は macOS だけで動きます');
  if (name === 'simulator') {
    if (sub !== 'create') throw new AbortError('使い方: anomalyhunt simulator create');
    console.log(await createDedicatedDevice()); return 0;
  }
  if (name === 'doctor') return doctor(values.config);
  const project = await loadProject(values.config);
  if (name === 'list') {
    for (const c of project.categories) { console.log(`${c.id}  ${c.title}`); for (const i of c.items) console.log(`  ${i.id}  ${i.title}`); }
    return 0;
  }
  if (name === 'check') {
    const { errors, warnings } = checkFeatures(project);
    for (const f of project.config.features ?? []) console.log(`${f.items?.length ? '○' : '－'} ${f.feature}: ${f.items?.join(', ') || `テストしない（${f.notTested}）`}`);
    for (const [n, modes] of Object.entries(project.config.services ?? {})) for (const [m, s] of Object.entries(modes)) if (s.start) console.log(`△ 代替 ${n}.${m}: ${s.replaces}（確かめられないこと: ${s.notCovered}）`);
    warnings.forEach((w) => console.warn(`注意: ${w}`)); errors.forEach((e) => console.error(`エラー: ${e}`));
    return errors.length ? 1 : 0;
  }

  if (positionals.length) selectItems(project.categories, positionals); // 誤りは、画面を開く前に知らせる
  const services = Object.fromEntries((values.service ?? []).map((s) => { const i = s.indexOf('='); if (i < 1) throw new AbortError(`--service は 名前=種類 の形で書いてください: ${s}`); return [s.slice(0, i), s.slice(i + 1)]; }));
  let ui: Awaited<ReturnType<typeof launchUi>> | undefined;
  let last = '';
  const session = new Session(project, {
    area: () => ui!.area(), frame: (r) => ui?.frame(r),
    state: (s) => {
      ui?.state(s);
      const line = s.phase === 'running' && s.current?.operation ? `${s.current.id} [${s.current.stepIndex}] ${s.current.operation} → ${s.current.expect}` : s.problem ? `${s.current?.id ?? ''} ${s.problem.title}\n${s.current?.expect ? `期待する結果: ${s.current.expect}\n` : ''}${s.problem.message}${s.problem.hints.map((h) => `\n  - ${h}`).join('')}` : s.preparing;
      if (line && line !== last) console.log(last = line);
    },
  }, { app: values.app as AppMode, view: values.view as ViewKind, services });
  if (values.speed) session.gate.setSpeed(Number(values.speed));
  ui = await launchUi();
  ui.onCommand((c) => { void session.handle(c); });
  session.publish();
  const finish = async () => { await session.close(); ui!.close(); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => { void finish(); });
  if (positionals.length) {
    await session.handle({ type: 'start', selectors: positionals });
    if (values.exit) {
      const settled = () => ['finished', 'failed', 'aborted', 'idle'].includes(session.state.phase);
      while (!settled() && !(await Promise.race([ui.closed.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 200))])));
      const ok = session.state.phase === 'finished' && !session.state.catalog.some((c) => c.items.some((i) => i.result === 'failed'));
      await finish(); await ui.closed;
      return ok ? 0 : 1;
    }
  }
  await ui.closed;
  await session.close();
  return 0;
}
/** 導入した直後にも使うので、設定ファイルがなくても、すべての表示方法を確かめます。 */
async function doctor(configPath?: string): Promise<number> {
  const config = configPath || await findConfig() ? (await loadConfig(configPath)).config : undefined;
  const views = config?.views ?? (Object.keys(VIEWS) as ViewKind[]);
  let bad = 0;
  for (const v of views) {
    try { await (v === 'ios' ? new IosSimulatorSurface() : new ChromiumSurface(v)).preflight(); console.log(`○ ${VIEWS[v]}`); }
    catch (e) { bad++; report(e, `× ${VIEWS[v]}: `); }
  }
  if (config) return bad ? 1 : 0;
  console.log('\n設定ファイルはまだありません。使わない表示方法の × は、そのままでかまいません。\n次にすること: npx anomalyhunt guide を読んで、設定とシナリオを書く');
  return bad === views.length ? 1 : 0;
}
/** 長い文書を最後まで書き出してから戻ります。途中で読むのをやめられても（head など）、エラーにしません。 */
function print(text: string): Promise<void> {
  return new Promise((resolve) => { process.stdout.once('error', () => resolve()); process.stdout.write(`${text}\n`, () => resolve()); });
}
// await の付け忘れなどで残った処理が、片付けの前にコマンドごと落とすのを防ぐ
process.on('unhandledRejection', (e) => { if (!(e instanceof StopError)) report(e, '待たれていない処理のエラー（await の付け忘れがないかを確かめてください）: '); });
function report(e: unknown, prefix = '') {
  console.error(prefix + messageOf(e));
  if (e instanceof AbortError) for (const h of e.hints) if (h) console.error(`  - ${h}`);
}
main().then((code) => process.exit(code), (e) => { report(e); process.exit(1); });
