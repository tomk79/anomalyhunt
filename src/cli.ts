#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { AppMode, ViewKind } from './types.js';
import { AbortError, StopError, messageOf } from './core/errors.js';
import { MAX_SPEED, SPEEDS } from './core/gate.js';
import { runDoctor } from './core/doctor.js';
import { printAll, readGuide } from './core/guide.js';
import { checkFeatures, loadProject, selectItems } from './core/load.js';
import { createEmulator } from './platform/android.js';
import { createDedicatedDevice } from './surfaces/ios-simulator.js';
import { summarize } from './core/summary.js';
import { Session } from './session.js';
import { CLOSE_LIMIT, launchUi, noUi, panelElectron, type Ui } from './ui/launch.js';
import { askInTerminal } from './ui/terminal.js';

const HELP = `使い方: anomalyhunt [対象] [オプション]

  anomalyhunt                 操作パネルを開く
  anomalyhunt all             全件を実行する
  anomalyhunt 4               カテゴリ 4 を実行する（04 のように 0 を付けた番号にも当たる）
  anomalyhunt 4-1             項目 4-1 だけを実行する

  anomalyhunt list            項目の一覧
  anomalyhunt check           シナリオと対応表の抜けを確かめる
  anomalyhunt doctor          必要な準備と権限を確かめる
  anomalyhunt simulator create  専用の iOS シミュレーターを作る
  anomalyhunt emulator create   専用の Android エミュレーターを作る（後ろに、使うシステムイメージを書ける）
  anomalyhunt guide           説明書を表示する。シナリオを書く人（エージェント）は、最初に読む
  anomalyhunt guide 話題      話題ごとの説明書: targets・scenarios・coverage・storage・stubs・recipes・sample

オプション:
  --target 名前               実行先（設定に targets を書いた場合）
  --app dev|built             アプリの起動方法
  --view pc|mobile|ios        ウェブの表示方法
  --service 名前=種類          外部サービスの切り替え（複数可）
  --speed 0.5|1|2|4|max       速度。max は、眺めるための間を置かない
  --config ファイル            設定ファイル
  --exit                      すべて終わるか、失敗・中止したら閉じる
  --keep-going                失敗しても次の項目へ進み、終わったら結果の数と時間を出す
  --headless                  画面と操作パネルを出さずに実行し、終わったら閉じる（mac-app では使えない）
  --no-build                  実行先の build を動かさず、いまある成果物を使う`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    target: { type: 'string' }, app: { type: 'string' }, view: { type: 'string' }, service: { type: 'string', multiple: true }, speed: { type: 'string' },
    config: { type: 'string' }, exit: { type: 'boolean' }, 'keep-going': { type: 'boolean' }, headless: { type: 'boolean' }, 'no-build': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } });
  if (values.help) { console.log(HELP); return 0; }
  if (values.version) { console.log(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version); return 0; }
  const [name, sub] = positionals;
  if (name === 'guide') { await printAll(await readGuide(sub)); return 0; } // 書くだけなら、macOS でなくてもできる
  const needMac = () => { if (process.platform !== 'darwin') throw new AbortError('画面を動かす実行は、この版では macOS だけでできます', ['guide・list・check は、ほかの OS でも使えます']); };
  if (name === 'simulator' || name === 'emulator' || name === 'doctor') needMac();
  if (name === 'simulator') {
    if (sub !== 'create') throw new AbortError('使い方: anomalyhunt simulator create');
    console.log(await createDedicatedDevice()); return 0;
  }
  if (name === 'emulator') {
    if (sub !== 'create') throw new AbortError('使い方: anomalyhunt emulator create [システムイメージ]');
    console.log(await createEmulator(positionals[2])); return 0;
  }
  if (name === 'doctor') return runDoctor(values.config, { log: (l) => console.log(l), problem: report });
  const project = await loadProject(values.config);
  if (name === 'list') {
    for (const c of project.categories) { console.log(`${c.id}  ${c.title}`); for (const i of c.items) console.log(`  ${i.id}  ${i.title}${i.manual ? '（個別に指定したときだけ）' : ''}${i.attended ? '（画面を出しているときだけ）' : ''}`); }
    return 0;
  }
  if (name === 'check') {
    const { errors, warnings } = checkFeatures(project);
    for (const f of project.config.features ?? []) console.log(`${f.items?.length ? '○' : '－'} ${f.feature}: ${f.items?.join(', ') || `テストしない（${f.notTested}）`}`);
    for (const [n, modes] of Object.entries(project.config.services ?? {})) for (const [m, s] of Object.entries(modes)) if (s.start) console.log(`△ 代替 ${n}.${m}: ${s.replaces}（確かめられないこと: ${s.notCovered}）`);
    warnings.forEach((w) => console.warn(`注意: ${w}`)); errors.forEach((e) => console.error(`エラー: ${e}`));
    return errors.length ? 1 : 0;
  }

  needMac();
  const { headless = false } = values, keepGoing = values['keep-going'] ?? false, exit = values.exit || headless;
  if (headless && !positionals.length) throw new AbortError('--headless には、実行する対象を書いてください', ['例: npx anomalyhunt all --headless --keep-going --speed max']);
  const speed = values.speed === undefined ? undefined : values.speed === 'max' ? MAX_SPEED : Number(values.speed);
  if (speed !== undefined && speed !== MAX_SPEED && !(SPEEDS as readonly number[]).includes(speed)) throw new AbortError(`--speed の「${values.speed}」は使えません`, [`選べるもの: ${SPEEDS.join('・')}・max`]);
  if (positionals.length) selectItems(project.categories, positionals); // 誤りは、画面を開く前に知らせる
  const services = Object.fromEntries((values.service ?? []).map((s) => { const i = s.indexOf('='); if (i < 1) throw new AbortError(`--service は 名前=種類 の形で書いてください: ${s}`); return [s.slice(0, i), s.slice(i + 1)]; }));
  let ui: Ui | undefined;
  let last = '', told = 0;
  let session: Session | undefined;
  const made = session = new Session(project, {
    area: () => ui!.area(), frame: (r) => ui?.frame(r),
    // 人が見ていない実行（端末につながっておらず、画面を出さないか、終わったら閉じるか、止まらずに進む）は、答えを待たずに中止する
    ask: process.stdin.isTTY && process.stdout.isTTY ? (headless ? askInTerminal : 'panel') : exit || keepGoing ? undefined : 'panel',
    state: (s) => {
      ui?.state(s);
      const line = s.asking ? `${s.asking.title}（操作パネルで答えてください）` : s.phase === 'running' && s.current?.operation ? `${s.current.id} [${s.current.stepIndex}] ${s.current.operation} → ${s.current.expect}` : s.problem ? `${s.current?.id ?? ''} ${s.problem.title}\n${s.current?.expect ? `期待する結果: ${s.current.expect}\n` : ''}${s.problem.message}${s.problem.hints.map((h) => `\n  - ${h}`).join('')}` : s.preparing;
      if (line && line !== last) console.log(last = line);
      // 止まらずに進むときは、失敗の理由を、ここで伝えないと残らない
      const reports = [...session?.reports.values() ?? []]; if (reports.length < told) told = 0;
      if (keepGoing) for (const r of reports.slice(told)) if (r.result === 'failed') console.log(`× ${r.id} 失敗: ${r.message}`); else if (r.result === 'skipped' && r.message) console.log(`－ ${r.id} 対象外: ${r.message}`);
      told = reports.length;
    },
  }, { target: values.target, app: values.app as AppMode, view: values.view as ViewKind, services }, {}, { keepGoing, headless, noBuild: values['no-build'] });
  if (speed) made.gate.setSpeed(speed);
  ui = headless ? noUi() : await launchUi(await panelElectron(project.dir, project.config.electron));
  ui.onCommand((c) => { void made.handle(c); });
  made.publish();
  // パネルを先に閉じて、書きかけのメモを受け取る。パネルが応えなくても、片付けは必ず行う
  const finish = async () => { ui!.close(); await Promise.race([ui!.closed, new Promise((r) => setTimeout(r, CLOSE_LIMIT))]); await made.close(); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => { void finish(); });
  if (positionals.length) {
    await made.handle({ type: 'start', selectors: positionals });
    if (made.state.notice) console.error(made.state.notice); // 始められなかった理由
    if (exit || keepGoing) {
      const settled = () => ['finished', 'failed', 'aborted', 'idle'].includes(made.state.phase);
      while (!settled() && !(await Promise.race([ui.closed.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 200))])));
      // 1件も動かしていないのに成功と答えると、実行先の選び間違いに気づけない
      const all = [...made.reports.values()], ok = made.state.phase === 'finished' && !all.some((r) => r.result === 'failed') && all.some((r) => r.result === 'passed');
      if (all.length) console.log(summarize(all, project.categories));
      if (exit) { await finish(); await ui.closed; return ok ? 0 : 1; }
    }
  }
  await ui.closed;
  await made.close();
  return 0;
}
// await の付け忘れなどで残った処理が、片付けの前にコマンドごと落とすのを防ぐ
process.on('unhandledRejection', (e) => { if (!(e instanceof StopError)) report(e, '待たれていない処理のエラー（await の付け忘れがないかを確かめてください）: '); });
function report(e: unknown, prefix = '') {
  console.error(prefix + messageOf(e));
  if (e instanceof AbortError) for (const h of e.hints) if (h) console.error(`  - ${h}`);
}
main().then((code) => process.exit(code), (e) => { report(e); process.exit(1); });
