import { pathToFileURL } from 'node:url';
import path from 'node:path';
import type { AppMode, Item, LaunchOptions, OpenedStorage, PrepareContext, Rect, StorageContext, ViewKind } from './types.js';
import { assertNoBuild, AppProcess, runBuild, startServices } from './core/app.js';
import { createContext } from './core/context.js';
import { AbortError, MissingDeviceError, NotStartedError, SkipError, StopError, maskError, maskWith, messageOf, withTimeout, type Question } from './core/errors.js';
import { Gate, type GateMode } from './core/gate.js';
import { selectItems, type Project } from './core/load.js';
import { copyText, createDraft, createRecord, findRecord, listRecords, readRecord, recordId, removeRecord, saveRecord, sendIssue, sendToAgent, type AnomalyRecord, type Draft, type RecordSummary } from './core/records.js';
import { resetAll, Safety } from './core/safety.js';
import { assertFinished, lockProject, markUnfinished } from './core/storage.js';
import { assertRunnable, browserFor, defaultViews, destination, runnableTargets, skips, targetTitle, VIEWS, type Destination } from './core/targets.js';
import { OS } from './platform/os.js';
import { countResults } from './core/summary.js';
import type { Surface } from './surfaces/surface.js';

export interface RunOptions { app: AppMode; view: ViewKind; services: Record<string, string>; /** 設定に targets を書いた場合の、実行先の名前。このとき app と view は使いません */ target?: string }
export type Phase = 'idle' | 'preparing' | 'running' | 'failed' | 'aborted' | 'finished';
export type ItemResult = 'passed' | 'failed' | 'skipped' | 'stopped';

/** パネルに出すもののすべて。UI はこれを描くだけで、自分では状態を持ちません。 */
export interface PanelState {
  project: string;
  phase: Phase;
  /** 準備中に、いま何をしているか */
  preparing: string;
  catalog: { id: string; title: string; items: { id: string; title: string; result?: ItemResult; /** 項番を指定したときだけ動く項目 */ manual?: boolean }[] }[];
  choices: { target: { value: string; label: string }[]; app: { value: string; label: string }[]; view: { value: string; label: string }[]; services: { name: string; modes: { value: string; label: string }[] }[] };
  options: RunOptions;
  mode: GateMode; speed: number;
  progress: { index: number; total: number };
  current?: { id: string; title: string; stepIndex: number; operation: string; expect: string; detail: string; /** 人が操作するのを待っている */ byHand?: boolean };
  problem?: { title: string; message: string; hints: string[] };
  /** 最後まで終わったときの、結果のまとめ */
  outcome?: { /** 結果の数と時間 */ text: string; /** 1件も動かさなかったか */ none: boolean; /** 失敗と、理由のある対象外 */ notes: { id: string; result: ItemResult; message: string }[] };
  record?: AnomalyRecord & { screenshotUrl: string | null; saved: boolean };
  draft?: Draft;
  /** 記録の一覧。開いている間だけ入ります */
  records?: RecordSummary[];
  /** 削除してよいかを、人に確かめている記録 */
  removing?: RecordSummary;
  /** 人に答えを待っていること。答えは、同じ id を添えた answer の命令で届きます */
  asking?: Question & { id: number };
  notice?: string;
}
export type Command =
  /** memo は、開いている記録の、書きかけのメモ。記録を閉じて進むので、先に保存します */
  | { type: 'start'; selectors: string[]; options?: RunOptions; memo?: string }
  | { type: 'retry' | 'next'; memo?: string }
  | { type: 'pause' | 'resume' | 'step' | 'stop' | 'anomaly' | 'cancelDraft' | 'openRecords' | 'closeRecords' | 'cancelRemove' | 'remove' | 'quit' }
  | { type: 'openRecord' | 'askRemove'; id: string }
  | { type: 'closeRecord'; memo: string }
  | { type: 'speed'; speed: number }
  /** id は、答えた質問の番号。別の質問への答えが、後から聞いた質問に当たらないようにします */
  | { type: 'answer'; id: number; yes: boolean }
  | { type: 'saveMemo'; memo: string }
  | { type: 'draft'; kind: Draft['kind']; memo: string }
  | { type: 'send'; title: string; body: string };

export interface UiPort {
  /** 製品の画面を置いてよい範囲 */
  area(): Rect;
  state(s: PanelState): void;
  frame(rect: Rect | null): void;
  /** 人に「はい・いいえ」で聞く手段。'panel' はパネルに出し、答えを answer の命令で受けます。関数なら、それで聞きます（端末など）。
   *  持たないときは、答える人がいないとみなし、聞かずに「いいえ」とします */
  ask?: 'panel' | ((q: Question, signal: AbortSignal) => Promise<boolean>);
}
export interface SessionDeps { createSurface?: (view: ViewKind, to: Destination, instance?: string) => Surface; gh?: string; copy?: (text: string) => Promise<void>; /** リセットと準備の制限時間（ミリ秒） */ prepareLimit?: number; /** 接続先の確認の制限時間（ミリ秒） */ verifyLimit?: number }
export interface SessionMode {
  /** 失敗しても、人を待たずに次の項目へ進む */
  keepGoing?: boolean;
  /** 画面を出さない */
  headless?: boolean;
  /** 実行先の build を動かさず、いまある成果物を使う */
  noBuild?: boolean;
}
/** 終わった項目の結果 */
export interface ItemReport { id: string; result: ItemResult; ms: number; message?: string }

/** 動かしているアプリの1つ */
interface Running { surface: Surface; safety: Safety; ctx: StorageContext }
interface Environment extends Running { key: string; app?: AppProcess; stopServices: () => Promise<void>; unlock: () => Promise<void>; storage: OpenedStorage; /** 項目の instances で動かしている、2つ目からのアプリ */ others: Map<string, Running> }
/** 画面を、横に等しく分けます */
const splitArea = (a: Rect, n: number): Rect[] => Array.from({ length: n }, (_, i) => ({ ...a, x: Math.round(a.x + a.width * i / n), width: Math.floor(a.width / n) }));

export class Session {
  readonly gate = new Gate(() => this.changed());
  readonly state: PanelState;
  private environment?: Environment;
  private running?: Promise<void>;
  private decide?: (d: 'retry' | 'next' | 'stop') => void;
  /** 人に聞いている間の、答えの受け口と、止めるときの合図 */
  private answer?: { id: number; give: (yes: boolean) => void }; private asking?: AbortController; private asked = 0;
  private recent: string[] = [];
  /** いまの実行で終わった項目の結果 */
  readonly reports = new Map<string, ItemReport>();
  /** 最後に操作していた画面。「異変！」で撮る */
  private watched?: () => Surface;
  /** いまの項目の、環境の準備まで終わったか */
  private ready = false;
  private failure?: string;
  /** 保存が途中で失敗し、ファイルの中身がメモとずれているかもしれない記録の場所 */
  private torn?: string;
  /** パネルから届いて、まだ保存し終えていないメモと、いまの書き込み。終わる前に、残さず保存する */
  private typed?: { dir: string; memo: string }; private writing?: Promise<void>;
  /** 前の実行の操作が終わらずに残っている画面。使い回さず、開き直す */
  private stale = false;
  /** 始めて、まだ終わっていない確認・リセット・準備。終わるまで、同じ保存先では何も始めない */
  private pending = new Set<{ what: string; work: Promise<unknown> }>();
  /** 残った処理が終わるのを待っている、ロックの解除 */
  private releasing?: Promise<void>;
  /** いま画面に出ているかもしれない、伏せると決めた値。前の画面が消えるまで持ち続ける */
  private secrets?: ReadonlySet<string>; private unreadable?: () => boolean; private everSecret: ReadonlySet<string>[] = [];
  private stopping = false;
  /** 一時停止・再開・コマ送りを受け付けた回数。始める命令より後に押されたものを、始めるときに取り消さないため */
  private pressed = 0;
  private queue: Promise<void> = Promise.resolve();
  private closing?: Promise<void>;

  constructor(private project: Project, private ui: UiPort, initial: Partial<RunOptions> = {}, private deps: SessionDeps = {}, private how: SessionMode = {}) {
    const { config, categories } = project;
    const services = config.services ?? {};
    // この OS で動くものだけを並べる。ほかの OS の分も書いた設定を、同じまま使えるようにするため
    const targets = runnableTargets(config.targets ?? {}).map((name) => [name, config.targets![name]] as const);
    const views = targets.length ? [] : config.views ? config.views.filter((v) => v !== 'ios' || OS === 'macos' || config.views!.length === 1) : defaultViews();
    const apps = targets.length ? [] : (['dev', 'built'] as const).filter((m) => config.app?.[m]);
    this.state = {
      project: config.name, phase: 'idle', preparing: '', mode: 'run', speed: 1, progress: { index: 0, total: 0 },
      catalog: categories.map((c) => ({ id: c.id, title: c.title, items: c.items.map(({ id, title, manual }) => ({ id, title, ...(manual ? { manual } : {}) })) })),
      choices: {
        target: targets.map(([value, t]) => ({ value, label: targetTitle(value, t) })),
        app: apps.map((value) => ({ value, label: value === 'dev' ? 'dev モード' : 'ビルド済み' })),
        view: views.map((value) => ({ value, label: VIEWS[value] })),
        services: Object.entries(services).map(([name, modes]) => ({ name, modes: Object.entries(modes).map(([value, m]) => ({ value, label: m.title ?? (m.start ? `${value}（代替）` : value) })) })),
      },
      options: this.validate({ ...(targets.length || initial.target ? { target: initial.target ?? targets[0]?.[0] } : {}), app: initial.app ?? apps[0], view: initial.view ?? views[0], services: { ...Object.fromEntries(Object.entries(services).map(([n, m]) => [n, Object.keys(m)[0]])), ...initial.services } }),
    };
  }

  private validate(o: RunOptions): RunOptions {
    const { config } = this.project;
    if (config.targets) {
      if (o.view || o.app) throw new AbortError('設定に targets があるので、--view と --app は使えません', [`--target で選んでください: ${Object.keys(config.targets).join(', ')}`]);
      if (!o.target || !Object.hasOwn(config.targets, o.target)) throw new AbortError(`実行先「${o.target ?? ''}」は設定にありません`, [`選べるもの: ${Object.keys(config.targets).join(', ')}`]);
    } else if (o.target) throw new AbortError('設定に targets がないので、--target は使えません', ['書き方: npx anomalyhunt guide targets']);
    else if (!config.app?.[o.app]) throw new AbortError(`app の「${o.app}」は設定にありません`);
    else if (!(config.views ?? Object.keys(VIEWS)).includes(o.view)) throw new AbortError(`view の「${o.view}」は使えません`);
    for (const [n, m] of Object.entries(o.services)) if (!config.services?.[n]?.[m]) throw new AbortError(`外部サービスの「${n}=${m}」は設定にありません`);
    return o;
  }
  private changed(patch: Partial<PanelState> = {}) {
    Object.assign(this.state, patch, { mode: this.gate?.mode ?? 'run', speed: this.gate?.speed ?? 1 });
    this.ui.state(this.state);
  }
  publish() { this.changed(); }

  /** パネルからの命令。失敗はパネルに表示し、外へは投げません。 */
  async handle(c: Command): Promise<void> {
    if (c.type === 'quit') return this.close();
    if ('memo' in c && c.memo !== undefined && this.state.record) this.typed = { dir: this.state.record.dir, memo: c.memo };
    // すぐ効くべきものは待たせない。状態を作り替えるものは、1つずつ順番に行う
    if (['pause', 'resume', 'step'].includes(c.type)) this.pressed++;
    if (['pause', 'resume', 'step', 'speed'].includes(c.type)) return this.attempt(c);
    if (c.type === 'anomaly' || c.type === 'openRecords') this.hold();
    const { pressed } = this;
    return this.queue = this.queue.then(() => this.attempt(c, pressed));
  }
  /** 一覧や記録を読んでいる間は眺められないので、進めない */
  private hold() { if (this.state.phase === 'running' || this.state.phase === 'preparing') this.gate.pause(); }
  /** 前の一時停止を解いて進みます。命令を受け付けた後に人が押していれば、そちらに従います */
  private unpause(pressed: number) { if (this.pressed === pressed && this.gate.mode !== 'run') this.gate.resume(); }
  private async attempt(c: Command, pressed = this.pressed) {
    if (this.closing) return;
    try { await this.dispatch(c, pressed); }
    catch (e) { this.changed({ notice: [messageOf(e), ...(e instanceof AbortError ? e.hints : [])].join('\n') }); }
  }
  private async dispatch(c: Command, pressed: number) {
    // メモは自動で保存されるので、読んでいるお知らせを消さない
    if (this.state.notice && c.type !== 'saveMemo') this.changed({ notice: undefined });
    switch (c.type) {
      case 'start': await this.keepMemo(c.memo); return this.restart(c.selectors, c.options, pressed);
      case 'pause': return this.gate.pause();
      case 'resume': return this.gate.resume();
      case 'step': return this.gate.stepOnce();
      case 'speed': return this.gate.setSpeed(c.speed);
      case 'answer': if (this.answer?.id === c.id) this.answer.give(c.yes); return;
      case 'stop': return this.stop();
      case 'retry': case 'next': await this.keepMemo(c.memo); return this.goOn(c.type, pressed);
      case 'anomaly': this.hold(); return this.anomaly();
      case 'saveMemo': return this.saveMemo(c.memo);
      case 'draft': {
        await this.saveMemo(c.memo);
        const { issue, agent } = this.project.config;
        return this.changed({ draft: await createDraft(c.kind, this.project.dir, this.record(), { repo: issue?.repo, labels: issue?.labels, agentCommand: agent?.command }) });
      }
      case 'cancelDraft': return this.changed({ draft: undefined });
      case 'send': return this.send(c.title, c.body);
      case 'closeRecord': if (this.state.record) await this.saveMemo(c.memo); return this.changed({ record: undefined, draft: undefined, ...await this.relist() });
      case 'openRecords': this.hold(); /* 順番を待つ間に、始まっていることがある */ return this.changed({ records: await listRecords(this.project.dir) });
      case 'closeRecords': return this.changed({ records: undefined });
      case 'openRecord': if (this.state.record) return; return this.changed({ record: this.shown(await this.orRelist(c.id, readRecord(this.project.dir, c.id)), true) });
      case 'askRemove': return this.changed({ removing: await this.orRelist(c.id, findRecord(this.project.dir, c.id)) });
      case 'cancelRemove': return this.changed({ removing: undefined });
      case 'remove': return this.remove();
    }
  }

  private async restart(selectors: string[], options: RunOptions | undefined, pressed: number) {
    const items = selectItems(this.project.categories, selectors);
    const next = options ? this.validate(options) : this.state.options;
    assertRunnable(items, destination(this.project.config, next), this.how.headless);
    await this.stop();
    if (this.closing) return;
    this.reports.clear();
    this.gate.reset(); this.unpause(pressed);
    for (const c of this.state.catalog) for (const i of c.items) if (items.some((x) => x.id === i.id)) delete i.result;
    this.changed({ phase: 'preparing', preparing: '始めています', options: next, record: undefined, draft: undefined, records: undefined, removing: undefined, problem: undefined, outcome: undefined, current: undefined, progress: { index: 0, total: items.length } });
    this.running = this.runAll(items).finally(() => { this.running = undefined; });
  }
  /** 失敗で止まったところから進みます。続けて届いた命令が一時停止できるように、進む前に状態を移します */
  private goOn(to: 'retry' | 'next', pressed: number) {
    const { decide } = this; if (!decide) return;
    this.decide = undefined; this.unpause(pressed);
    this.changed({ phase: 'preparing', preparing: '始めています', problem: undefined, record: undefined, draft: undefined, records: undefined, removing: undefined });
    decide(to);
  }
  /** いまの実行が終わるまで待ちます */
  async done() { await this.running; }
  private async stop() {
    if (!this.running) return;
    this.stopping = true; this.gate.stop(); this.decide?.('stop'); this.asking?.abort();
    try { await this.running; } finally { this.stopping = false; }
  }

  private async runAll(items: Item[]) {
    try {
      for (let i = 0; i < items.length;) {
        const it = items[i];
        // 前の項目の終わりで止まっているなら、眺めている画面を変えずに待つ
        await this.gate.pass();
        this.recent = []; this.failure = undefined;
        this.changed({ progress: { index: i + 1, total: items.length }, problem: undefined, current: { id: it.id, title: it.title, stepIndex: 0, operation: '', expect: '', detail: '' } });
        const started = performance.now(); const done = (r: ItemResult, message?: string) => { this.reports.set(it.id, { id: it.id, result: r, ms: performance.now() - started, ...(message ? { message } : {}) }); if (r !== 'stopped') this.result(it.id, r); }; // 中止の印は一覧に付けない
        if (skips(it, this.to)) { done('skipped'); i++; continue; }
        if (it.attended && this.how.headless) { done('skipped', '画面を出さない実行（--headless）では動かさない項目です'); i++; continue; }
        try { this.ready = false; await this.runItem(it); done('passed'); i++; }
        catch (x) {
          const e = this.hide(x); if (e instanceof StopError || this.stopping) throw e;
          if (e instanceof SkipError) { this.ui.frame(null); done('skipped', messageOf(e)); i++; continue; }
          // 項目ごとの準備のつまずきなら、次の項目には進める。安全を確かめられないときと、環境を用意できないときは、必ず止める
          if (e instanceof AbortError && !(this.how.keepGoing && this.ready && e.kind !== 'safety')) { done('stopped', messageOf(e)); throw e; }
          this.failure = messageOf(e);
          done('failed', this.failure);
          this.ui.frame(null);
          if (this.how.keepGoing) { i++; continue; }
          const d = new Promise<'retry' | 'next' | 'stop'>((r) => { this.decide = r; });
          // 製品の画面には触れず、そのまま残す
          this.changed({ phase: 'failed', problem: { title: '期待した結果になりませんでした', message: this.failure, hints: [] } });
          const decision = await d; this.decide = undefined;
          if (decision === 'stop') throw new StopError();
          if (decision === 'next') i++;
        }
      }
      const reports = [...this.reports.values()];
      this.changed({ phase: 'finished', preparing: '', outcome: {
        text: countResults(reports), none: reports.every((r) => r.result === 'skipped'),
        notes: reports.flatMap(({ id, result, message }) => message && result !== 'passed' ? [{ id, result, message }] : []),
      } });
    } catch (x) {
      // 項目の外（次の項目の準備など）で起きたつまずきにも、アプリの出力が入ることがある
      const e = this.hide(x);
      this.ui.frame(null);
      if (e instanceof StopError || this.stopping) {
        const id = this.state.current?.id; if (id && !this.find(id)?.result) this.result(id, 'stopped');
        this.changed({ phase: 'idle', preparing: '', problem: undefined, current: undefined });
      } else this.changed({ phase: 'aborted', preparing: '', problem: { title: '中止しました', message: messageOf(e), hints: e instanceof AbortError ? e.hints : [] } });
    }
  }
  /** これまでに一度でも伏せた値は、別の項目の失敗の文にも出さない */
  private mask = (text: string) => maskWith(this.everSecret.flatMap((s) => [...s]))(text);
  private hide(x: unknown) { const { mask } = this; return x instanceof Error ? maskError(x, mask) : new Error(mask(messageOf(x))); }
  /** 閉じるときのつまずきは知らせるだけにし、サーバーやロックの片付けへ進む。普段のデータが書き換わっていたら、その知らせを返す */
  private async closeSurface(s: Surface): Promise<string | void> { return s.close().catch((e) => { console.error(this.hide(e).message); }); }
  /** もう中止はできないときに、知らせるだけにします */
  private tell(note: string | void) { if (note) console.error(this.hide(note).message); }
  private find(id: string) { return this.state.catalog.flatMap((c) => c.items).find((i) => i.id === id); }
  private result(id: string, r: ItemResult) { const i = this.find(id); if (i) i.result = r; this.changed(); }

  private async runItem(it: Item) {
    const env = await this.prepareItem(it).catch((e) => {
      // 準備でのつまずきは、製品の「失敗」と区別する
      throw e instanceof AbortError || e instanceof StopError || e instanceof SkipError ? e : new AbortError(`項目 ${it.id} の準備でつまずきました: ${messageOf(e)}`);
    });
    this.changed({ phase: 'running', preparing: '' });
    const instances = Object.fromEntries([...env.others].map(([n, r]) => [n, { surface: r.surface, url: r.ctx.url, start: it.instances![n].start }]));
    const { t, guard, secretTexts, unreadable, active, end } = createContext({
      surface: env.surface, gate: this.gate, timeout: this.project.config.timeout ?? 8000,
      env: { target: this.to.name, view: this.to.view, os: OS, app: this.to.server, services: this.state.options.services, url: env.ctx.url }, start: it.start,
      instances, dir: this.project.dir, mask: this.mask, attended: !this.how.headless,
      hooks: {
        onStep: (operation, expect, stepIndex, byHand) => this.changed({ current: { id: it.id, title: it.title, stepIndex, operation, expect, detail: '', ...(byHand ? { byHand } : {}) } }),
        onOperation: (detail, refined) => { this.recent = [...(refined ? this.recent.slice(0, -1) : this.recent), detail].slice(-10); this.changed({ current: { ...this.state.current!, detail } }); },
        frame: (r) => this.ui.frame(r),
      },
    });
    this.secrets = secretTexts; this.unreadable = unreadable; this.everSecret.push(secretTexts); this.watched = active;
    const all: Running[] = [env, ...env.others.values()];
    try { await guard(async () => { await this.gate.orStop(Promise.resolve(it.run(t))); for (const { surface } of all) await surface.settle(this.mask); }); } finally { if (!await end()) this.stale = true; }
    // 項目の間に、アプリが普段の保存先へ書いていないか。次のリセットを待たずに気づく
    for (const { surface } of all) if (surface.begin && !this.stale) { if (await surface.alive()) await surface.verifyIsolation?.(); else await surface.untouched?.(); }
    if (!this.state.current?.stepIndex) throw new Error(`項目 ${it.id} に t.step がありません`);
  }

  /** いま選ばれている実行先 */
  private get to(): Destination { return destination(this.project.config, this.state.options); }

  /** 接続先の確認・リセット・事前準備をして、最初のページを開きます */
  private async prepareItem(it: Item): Promise<Environment> {
    const env = await this.ensureEnvironment(it.launch);
    try { await this.ensureInstances(it, env); } catch (e) { this.stale = true; throw e; }
    this.ready = true;
    // アプリを閉じてから消すので、途中でつまずいた画面は使い回せない
    try { return await this.resetItem(it, env); } catch (e) { if (env.surface.begin) this.stale = true; throw e; }
  }
  private async resetItem(it: Item, env: Environment): Promise<Environment> {
    this.changed({ phase: 'preparing', preparing: '接続先を確かめ、初期状態に戻しています' });
    const others = [...env.others].map(([name, r]) => ({ ...r, name }));
    this.watched = undefined;
    await resetAll([env, ...others], (work, what) => this.within(work, what));
    this.secrets = undefined; this.unreadable = undefined;
    const prepare: PrepareContext = {
      url: env.ctx.url, dir: env.ctx.dir || undefined, env: env.ctx.env, appDir: env.ctx.appDir,
      instances: Object.fromEntries(others.map(({ name, ctx }) => [name, { dir: ctx.dir || undefined, appDir: ctx.appDir }])),
      skip: (reason) => { if (!reason?.trim()) throw new Error('skip には、確かめられない理由を書いてください'); throw new SkipError(reason); },
    };
    if (it.prepare) await this.within(async () => { await it.prepare!(prepare); }, 'prepare');
    // 1つ目を最後に開いて、手前に置く
    for (const { name, ...r } of others) await this.openStart(r, it.instances![name]);
    await this.openStart(env, it);
    return env;
  }
  /** 項目の条件をそろえて、最初の画面を開きます */
  private async openStart({ surface, safety, ctx }: Running, x: Pick<Item, 'launch' | 'browser'> & { start?: string }) {
    const start = x.start ?? '/';
    await surface.recalibrate();
    await this.gate.pass();
    if (surface.begin) {
      await surface.begin(start, x.launch); await surface.verifyIsolation?.();
      // fileStorage の確認は、保存先に書き込むことがある。置いたばかりの初期データを壊すので、読むだけの customStorage に限る
      if (this.storageOf(this.to).kind === 'custom') await safety.verifyAgain();
      return;
    }
    await surface.arrange?.(browserFor(this.to, x.browser));
    await surface.open(new URL(start, ctx.url).href);
  }
  private storageOf(to: Destination) { return to.target?.storage ?? this.project.config.storage; }

  /** 項目の instances を、必要なものだけ動いている状態にします */
  private async ensureInstances(it: Item, env: Environment) {
    const names = Object.keys(it.instances ?? {}); const to = this.to, { dir } = this.project, { headless } = this.how;
    for (const [name, r] of env.others) if (!names.includes(name) || !await r.surface.alive()) { env.others.delete(name); const note = await this.closeSurface(r.surface); if (note) throw new AbortError(note, [], 'safety'); }
    const [first, ...rest] = splitArea(this.ui.area(), names.length + 1); const shared = names.length > 0;
    await env.surface.setArea?.(first, shared);
    for (const [i, name] of names.entries()) {
      const now = env.others.get(name); if (now) { await now.surface.setArea?.(rest[i], shared); continue; }
      if (this.stopping) throw new StopError();
      this.changed({ phase: 'preparing', preparing: `一緒に動かすアプリ「${name}」を起動しています` });
      const surface = this.deps.createSurface?.(to.view as ViewKind, to, name) ?? to.create(dir, name); await this.preflight(surface);
      // サーバーを共有していれば、保存先も1つ。アプリが直接ファイルに保存するときだけ、フォルダを分ける
      const own = this.storageOf(to).kind === 'file' && !to.server ? await this.storageOf(to).open(dir, name) : undefined;
      const storage: OpenedStorage = own ?? { ...env.storage, reset: async () => {}, seed: this.storageOf(to).kind === 'app' ? env.storage.seed : undefined };
      const { ctx, safety, setUp } = this.connect(surface, storage, { url: env.ctx.url, env: { ...env.ctx.env, ...storage.env }, instance: name });
      await safety.verify(surface, !surface.begin);
      const r: Running = { surface, safety, ctx }; env.others.set(name, r); // 起動でつまずいても、片付けの対象にする
      await surface.launch({ url: ctx.url, area: rest[i], env: ctx.env, launch: it.instances![name].launch, headless, shared }); setUp();
    }
  }
  /** 必要な準備と権限を確かめます。専用のシミュレーターやエミュレーターがなければ、人に聞いてから作ります。
   *  断られたときと、答える人がいないときは、作り方を添えて中止します */
  private async preflight(surface: Surface) {
    try { return await surface.preflight(this.how.headless); }
    catch (e) {
      if (!(e instanceof MissingDeviceError) || !await this.confirm(e.question)) throw e;
      this.changed({ phase: 'preparing', preparing: `${e.what}を作っています` });
      let made: string;
      try { made = await e.create(); }
      catch (x) { throw new AbortError(`${e.what}を作れませんでした: ${messageOf(x)}`, [...(x instanceof AbortError ? x.hints : []), `原因を除いてから、もう一度始めてください。自分で作るときは: ${e.command}`], 'preflight'); }
      // 途中で止められても、作ったことと消し方は残す
      this.changed({ preparing: made, notice: made });
      if (this.stopping) throw new StopError();
      try { await surface.preflight(this.how.headless); }
      catch (x) { throw x instanceof MissingDeviceError ? new AbortError(`${e.what}を作りましたが、見つかりません`, [made, '一覧に出ているかを確かめ、もう一度始めてください'], 'preflight') : x; }
    }
  }
  /** 人に「はい・いいえ」で聞きます。答える人がいないときは「いいえ」です */
  private async confirm(q: Question): Promise<boolean> {
    const { ask } = this.ui; if (!ask) return false;
    const stop = this.asking = new AbortController();
    try {
      let yes: boolean;
      if (ask === 'panel') {
        const id = ++this.asked;
        const answer = new Promise<boolean>((give) => { this.answer = { id, give }; stop.signal.addEventListener('abort', () => give(false)); });
        this.changed({ asking: { ...q, id } }); yes = await answer;
      } else yes = await ask(q, stop.signal).catch(() => false);
      if (this.stopping) throw new StopError();
      return yes;
    } finally { this.answer = undefined; this.asking = undefined; if (this.state.asking) this.changed({ asking: undefined }); }
  }
  /** 画面と保存先を組にして、安全の確認をできるようにします。setUp は、起動した後に呼びます */
  private connect(surface: Surface, storage: OpenedStorage, o: { url: string; env: Record<string, string>; instance?: string }) {
    const ctx: StorageContext = { ...o, marker: storage.marker, dir: storage.dir };
    let launched = false; const needApp = () => { if (!launched) throw new NotStartedError('アプリをまだ起動していません'); };
    if (surface.begin) ctx.screen = { shows: async (text) => { needApp(); return (await surface.find({ text })).length > 0; }, restart: async () => { needApp(); await surface.restart?.(); } };
    const safety = new Safety(storage, ctx, this.deps.verifyLimit, (work, what) => this.watch(work, what));
    return { ctx, safety, setUp: () => { launched = true; ctx.appDir = surface.appDir; } };
  }

  /** 待つのをやめても、処理そのものは止められない。終わったかどうかを覚えておく */
  private async within(work: () => Promise<void>, what: string) {
    const ms = this.deps.prepareLimit ?? 60_000;
    const finished = await markUnfinished(this.project.dir, what);
    const running = Promise.resolve().then(work).finally(finished); this.watch(running, what);
    await withTimeout(running, ms, `${what}が ${ms / 1000} 秒以内に終わりませんでした`);
  }

  private watch(work: Promise<unknown>, what: string) {
    const entry = { what, work }; this.pending.add(entry); const off = () => { this.pending.delete(entry); }; work.then(off, off);
  }

  /** 残った処理がある間は、ほかの起動にも保存先を渡さない。プロセスが先に終わった場合は、未完了の印が守る */
  private async release(unlock: () => Promise<void>) {
    if (!this.pending.size) return unlock();
    this.releasing = Promise.allSettled([...this.pending].map((p) => p.work)).then(unlock).catch(() => {});
  }

  /** launch は、新しく起動するときの、項目の条件 */
  private async ensureEnvironment(launchOptions?: LaunchOptions): Promise<Environment> {
    const [left] = this.pending;
    if (left) throw new AbortError(`前の${left.what}がまだ終わっていないため、始めずに中止しました（後から書き込まれて、結果が変わるのを防ぐため）`, ['少し待ってから、もう一度始めてください', '終わらないときは、このコマンドを終了し、保存先の状態を確かめてから起動し直してください'], 'safety');
    await this.releasing;
    const { services } = this.state.options; const to = this.to;
    const key = JSON.stringify([to.name, to.server, to.view, services]);
    const now = this.environment;
    if (now?.key === key && !this.stale && (now.app?.running ?? true) && await now.surface.alive()) return now;
    const notes = await this.teardown(); if (notes.length) throw new AbortError(notes.join('\n'), [], 'safety'); // 控え直すと、書き換わった後の状態が基準になってしまう
    const prep = (preparing: string) => { if (this.stopping) throw new StopError(); this.changed({ phase: 'preparing', preparing }); };
    const { config, dir } = this.project;
    prep('必要な準備と権限を確かめています');
    const surface = this.deps.createSurface?.(to.view as ViewKind, to) ?? to.create(dir);
    await this.preflight(surface);
    // 途中でつまずいても、始めたものだけを逆の順に片付ける
    const undo: (() => Promise<void>)[] = [];
    try {
      const unlock = await lockProject(dir); undo.push(() => this.release(unlock));
      await assertFinished(dir); await assertNoBuild(dir);
      const storage = await (to.target?.storage ?? config.storage).open(dir);
      prep('外部サービスを用意しています');
      const svc = await startServices(config.services ?? {}, services); undo.push(svc.stop);
      const launch = to.server ? config.app![to.server]! : undefined;
      const env = { ...svc.env, ...storage.env };
      let app: AppProcess | undefined;
      if (launch) {
        const started = app = new AppProcess(launch, path.resolve(dir, launch.cwd ?? '.'), env); undo.push(() => started.stop());
        prep('アプリを起動しています');
        await app.start();
      }
      const build = to.target && 'build' in to.target ? to.target.build : undefined;
      if (build && !this.how.noBuild) { prep('アプリをビルドしています（初めては、数分かかることがあります）'); await runBuild(build, dir, env, () => this.stopping); }
      const { ctx, safety, setUp } = this.connect(surface, storage, { url: launch?.url ?? '', env });
      // 画面を開くだけでも書き込むアプリがあるので、開く前にも確かめる
      prep('接続先がテスト専用かを確かめています');
      await safety.verify(surface, !surface.begin);
      prep(/^ios/.test(to.view) ? 'シミュレーターを起動しています（1〜2分かかることがあります）' : to.view === 'android-app' ? 'エミュレーターを起動しています（初めては、数分かかることがあります）' : surface.begin ? 'アプリを起動しています' : 'ブラウザを起動しています');
      undo.push(async () => this.tell(await this.closeSurface(surface)));
      await surface.launch({ url: ctx.url, area: this.ui.area(), env, launch: launchOptions, headless: this.how.headless }); setUp();
      return this.environment = { key, app, surface, safety, stopServices: svc.stop, unlock, storage, ctx, others: new Map() };
    } catch (e) { for (const f of undo.reverse()) await f().catch(() => {}); throw e; }
  }
  /** 途中で閉じた画面からの、普段のデータが書き換わったという知らせを返します */
  private async teardown(): Promise<string[]> {
    const e = this.environment; this.environment = undefined; this.stale = false;
    if (!e) return [];
    const notes: string[] = []; for (const s of [...[...e.others.values()].map((r) => r.surface), e.surface]) { const note = await this.closeSurface(s); if (note) notes.push(note); }
    await e.app?.stop(); await e.stopServices();
    await this.release(e.unlock); return notes;
  }
  /** 何度呼ばれても片付けは1回だけで、どの呼び出しも、終わるまで待ちます */
  close(): Promise<void> { return this.closing ??= (async () => { await this.lastMemo(); await this.stop(); for (const note of await this.teardown()) this.tell(note); })(); }

  private async anomaly() {
    const { current, options } = this.state;
    if (!current || !this.environment || this.state.record) return;
    // 押した瞬間の状況を、撮影を待つ前に控える
    const moment = { itemId: current.id, itemTitle: current.title, stepIndex: current.stepIndex, operation: current.operation, expect: current.expect, recentOperations: [...this.recent], failure: this.failure, project: this.state.project, view: this.to.title, app: this.to.server ?? '', target: options.target, services: options.services, speed: this.gate.speed, at: new Date().toISOString() };
    const { shot, reason } = await this.capture(this.watched?.() ?? this.environment.surface);
    const r = await createRecord(this.project.dir, { ...moment, noScreenshot: reason }, shot);
    this.changed({ record: this.shown(r, false), records: undefined, removing: undefined });
  }
  private shown(r: AnomalyRecord, saved: boolean) { return { ...r, screenshotUrl: r.screenshot ? pathToFileURL(path.join(this.project.dir, r.screenshot)).href : null, saved }; }
  /** 一覧を開いていれば、いまの中身に合わせます */
  private async relist(): Promise<Partial<PanelState>> { return this.state.records ? { records: await listRecords(this.project.dir) } : {}; }
  /** 外で消されるなどして失敗したら、一覧を作り直します。開いている記録がもうないときは、閉じます */
  private async orRelist<T>(id: string, work: Promise<T>): Promise<T> {
    try { return await work; } catch (e) {
      const list = await listRecords(this.project.dir), { record } = this.state;
      this.changed({ ...(this.state.records ? { records: list } : {}), ...(record && recordId(record) === id && !list.some((r) => r.id === id) ? { record: undefined, draft: undefined } : {}) });
      throw e;
    }
  }
  /** 確認を出しているときだけ動きます。消すのは、人が確認で見た1件だけです。 */
  private async remove() {
    const { removing, record } = this.state; if (!removing) throw new Error('削除する記録を選んでください');
    this.changed({ removing: undefined });
    await this.orRelist(removing.id, removeRecord(this.project.dir, removing.id));
    this.changed({ ...(record && recordId(record) === removing.id ? { record: undefined, draft: undefined } : {}), ...await this.relist(), notice: '記録を削除しました' });
  }
  /** 伏せる値が写る画像は残しません。写っていないと確かめられないときも同じです。 */
  private async capture(surface: Surface): Promise<{ shot: Buffer | null; reason?: string }> {
    const secrets = [...this.secrets ?? []];
    try {
      const visible = async () => !!this.unreadable?.() || secrets.length > 0 && await surface.shows(secrets);
      if (await visible()) return { shot: null, reason: '伏せる値が画面に見えているか、見えていないことを確かめられないため（キーボードやダイアログが開いているときなど）' };
      const shot = await surface.screenshot();
      if (await visible()) return { shot: null, reason: '伏せる値が画面に見えているか、見えていないことを確かめられないため（キーボードやダイアログが開いているときなど）' };
      return { shot };
    } catch { return { shot: null, reason: secrets.length ? '伏せる値が写らないことを確かめられなかったため' : '撮影できなかったため' }; }
  }
  private record(): AnomalyRecord {
    const r = this.state.record; if (!r) throw new Error('記録がありません');
    const { screenshotUrl: _u, saved: _s, ...record } = r; return record;
  }
  private async saveMemo(memo: string) {
    const before = this.record(), failed = this.torn === before.dir;
    // 開いて閉じただけで、人が直した report.md を作り直さない
    if (memo !== before.memo || failed) {
      this.torn = before.dir;
      try { await (this.writing = saveRecord(this.project.dir, { ...before, memo })); this.torn = undefined; }
      catch (e) { throw new AbortError(`メモを保存できませんでした: ${messageOf(e)}`, ['書いた文字は、まだメモの欄にあります。必要なら控えてください']); }
    }
    if (this.typed?.dir === before.dir && this.typed.memo === memo) this.typed = undefined;
    this.changed({ record: { ...this.state.record!, memo, saved: true }, ...(failed ? { notice: undefined } : {}) }); // 直ったら、保存できなかったという知らせを消す
  }
  /** 記録を閉じて進む前に、書きかけのメモを残します。残せなければ、例外で止めて進めません */
  private async keepMemo(memo?: string) { if (memo !== undefined && this.state.record) await this.saveMemo(memo); }
  /** 閉じる前に、順番を待っているメモも保存します。もうパネルには出せないので、残せなければ、理由と中身を端末に出します */
  private async lastMemo() {
    await this.writing?.catch(() => {});
    const { typed } = this; if (!typed || typed.dir !== this.state.record?.dir) return;
    await this.saveMemo(typed.memo).catch((e) => this.tell(`${messageOf(e)}\n書いたメモ: ${typed.memo}`));
  }
  /** 確認画面を開いているときだけ動きます。送るのは、人が画面で見た内容そのものです。 */
  private async send(title: string, body: string) {
    const { draft } = this.state; const r = this.record(); const { config, dir } = this.project;
    if (!draft?.canSend) throw new Error('確認画面を開いてから送ってください');
    this.changed({ draft: undefined });
    try {
      let notice: string;
      if (draft.kind === 'issue') notice = `Issue を登録しました: ${await sendIssue({ repo: draft.destination.replace('GitHub の ', ''), title, body, labels: config.issue?.labels, projectDir: dir, gh: this.deps.gh })}`;
      else if (config.agent?.command) notice = await sendToAgent(config.agent.command, body, dir, r.dir);
      else { await (this.deps.copy ?? copyText)(body); notice = '依頼文をコピーしました。エージェントに貼り付けてください'; }
      this.changed({ notice });
    } catch (e) { this.changed({ draft: { ...draft, title, body } }); throw e; }
  }
}
