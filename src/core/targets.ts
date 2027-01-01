import type { AppMode, BrowserOptions, Config, Item, TargetConfig, TargetKind, TestContext, ViewKind } from '../types.js';
import { AndroidAppSurface } from '../surfaces/android-app.js';
import { ChromiumSurface } from '../surfaces/chromium.js';
import { ElectronSurface } from '../surfaces/electron.js';
import { IosAppSurface } from '../surfaces/ios-app.js';
import { IosSimulatorSurface } from '../surfaces/ios-simulator.js';
import { LinuxAppSurface } from '../surfaces/linux-app.js';
import { MacAppSurface } from '../surfaces/mac-app.js';
import { WindowsAppSurface } from '../surfaces/windows-app.js';
import type { Surface } from '../surfaces/surface.js';
import { OS, OS_TITLE, type OsName } from '../platform/os.js';
import { chromeArgsProblem } from '../surfaces/chrome-args.js';
import { AbortError, messageOf } from './errors.js';
import { globToRegExp } from './urls.js';

export const VIEWS: Record<ViewKind, string> = { pc: 'PC 表示', mobile: 'モバイル表示', ios: 'iOS シミュレーター' };
export const KINDS: Record<TargetKind, string> = { chrome: 'Chrome', 'safari-ios': 'iOS シミュレーターの Safari', electron: 'Electron', 'mac-app': 'macOS のアプリ', 'windows-app': 'Windows のアプリ', 'linux-app': 'Linux のアプリ', 'ios-app': 'iOS シミュレーターのアプリ', 'android-app': 'Android エミュレーターのアプリ' };
/** 決まった OS でしか動かない実行先。iOS のシミュレーターは macOS にしかなく、PC のアプリは、その OS のものしか動かない */
const ONLY: Partial<Record<TargetKind, OsName>> = { 'safari-ios': 'macos', 'ios-app': 'macos', 'mac-app': 'macos', 'windows-app': 'windows', 'linux-app': 'linux' };
/** この OS では動かせないときの理由。動かせるなら undefined */
export function unsupported(kind: TargetKind, os: OsName = OS): string | undefined { const only = ONLY[kind]; return only && only !== os ? `${KINDS[kind]}は、${OS_TITLE[only]} だけで動かせます` : undefined; }
/** 使う表示方法の既定 */
export const defaultViews = (os: OsName = OS) => (Object.keys(VIEWS) as ViewKind[]).filter((v) => v !== 'ios' || os === 'macos');
/** 選べる実行先の名前。この OS で動くものだけ。1つもなければ、理由を伝えられるように、すべて */
export function runnableTargets(targets: Record<string, TargetConfig>, os: OsName = OS): string[] { const all = Object.keys(targets), here = all.filter((n) => !unsupported(targets[n].kind, os)); return here.length ? here : all; }
const PC_APPS: TargetKind[] = ['mac-app', 'windows-app', 'linux-app'];
const isWeb = (t: TargetConfig) => t.kind === 'chrome' || t.kind === 'safari-ios';

/** 選んだ条件から決まる、実際に動かすもの */
export interface Destination {
  name: string; title: string; view: TestContext['env']['view'];
  /** 起動しておくアプリ（開発サーバーなど） */
  server?: AppMode;
  target?: TargetConfig;
  /** instance は、一緒に動かす、2つ目からのアプリの名前。保存先を分けます */
  create(projectDir: string, instance?: string): Surface;
}
export const targetTitle = (name: string, t: TargetConfig) => t.title ?? `${name}（${KINDS[t.kind]}）`;

export function destination(config: Config, o: { target?: string; view: ViewKind; app: AppMode }): Destination {
  if (!config.targets) return { name: o.view, title: VIEWS[o.view], view: o.view, server: o.app, create: (dir) => o.view === 'ios' ? new IosSimulatorSurface(dir) : new ChromiumSurface(o.view) };
  const name = o.target ?? '', t = config.targets[name]; const base = { name, title: targetTitle(name, t), target: t, server: t.app };
  switch (t.kind) {
    case 'chrome': return { ...base, view: t.size ?? 'pc', create: () => new ChromiumSurface(t.size ?? 'pc', t.chromeArgs) };
    case 'safari-ios': return { ...base, view: 'ios', create: (dir) => new IosSimulatorSurface(dir) };
    case 'electron': return { ...base, view: t.kind, create: (dir, x) => new ElectronSurface(t, x ? `${name}--${x}` : name, dir, config.electron) };
    case 'mac-app': return { ...base, view: t.kind, create: (dir, x) => new MacAppSurface(t, x ? `${name}--${x}` : name, dir) };
    case 'windows-app': return { ...base, view: t.kind, create: (dir, x) => new WindowsAppSurface(t, x ? `${name}--${x}` : name, dir) };
    case 'linux-app': return { ...base, view: t.kind, create: (dir, x) => new LinuxAppSurface(t, x ? `${name}--${x}` : name, dir) };
    case 'ios-app': return { ...base, view: t.kind, create: (dir) => new IosAppSurface(t, dir) };
    case 'android-app': return { ...base, view: t.kind, create: (dir) => new AndroidAppSurface(t, dir) };
  }
}

/** 実行先の browser に、項目の browser を重ねます。通信の差し替えは、項目のものを先に見ます */
export function browserFor(to: Destination, own?: BrowserOptions): BrowserOptions | undefined {
  const base = to.target?.kind === 'chrome' ? to.target.browser : undefined; if (!base || !own) return own ?? base;
  const failOn = base.failOn || own.failOn ? { failOn: { ...base.failOn, ...own.failOn } } : {};
  return { ...base, ...own, ...failOn, routes: [...own.routes ?? [], ...base.routes ?? []] };
}
/** browser.failOn に書き間違いがあれば、その説明。効かないまま「成功」と出るのを防ぎます */
export function failOnProblem(f: BrowserOptions['failOn']): string | undefined {
  if (f === undefined) return undefined; const how = "browser.failOn は、{ pageError: true, serverError: ['http://localhost:3000/**'] } のように書いてください";
  if (!f || typeof f !== 'object' || Object.keys(f).some((k) => !['pageError', 'serverError'].includes(k)) || !['undefined', 'boolean'].includes(typeof f.pageError)) return how;
  const s = f.serverError; if (s === undefined || typeof s === 'boolean') return undefined;
  if (!Array.isArray(s) || s.some((x) => !(x instanceof RegExp) && typeof x !== 'string')) return how;
  try { s.forEach((x) => typeof x === 'string' && globToRegExp(x)); } catch (e) { return `browser.failOn.serverError に書いた${messageOf(e)}`; }
  return undefined;
}
/** 項目の skipOn に、いまの実行先・表示方法・OS のどれかが書かれているか */
export const skips = (it: Pick<Item, 'skipOn'>, to: Pick<Destination, 'name' | 'view'>, os: OsName = OS) => it.skipOn.some((x) => x === to.name || x === to.view || x === os);
/** この実行先では動かせない項目を、始める前に知らせます。黙って条件を外したまま進めないためです */
export function assertRunnable(items: Item[], to: Destination, headless = false) {
  const kind = to.target?.kind ?? (to.view === 'ios' ? 'safari-ios' : 'chrome'); const skip = `実行先「${to.name}」で動かさないなら、項目の skipOn に '${to.name}' を書いてください`;
  const never = unsupported(kind); if (never) throw new AbortError(`${never}（選んだ実行先: ${to.title}）`, ['この OS で動く実行先を、--target か操作パネルで選んでください'], 'preflight');
  if (headless && PC_APPS.includes(kind)) throw new AbortError(`画面を出さない実行（--headless）は、${kind} では使えません。本物のマウスで、画面に出ているウィンドウを押すためです（選んだ実行先: ${to.title}）`);
  for (const it of items) {
    if (skips(it, to) || (it.attended && headless)) continue;
    const no = (why: string) => new AbortError(`項目 ${it.id} ${why}`, [skip]); const all = [it, ...Object.values(it.instances ?? {})];
    if (it.instances && !['chrome', 'electron', ...PC_APPS].includes(kind)) throw no('の instances は、chrome・electron と PC のアプリ（mac-app・windows-app・linux-app）だけで使えます');
    if (all.some((x) => x.browser) && kind !== 'chrome') throw no('の browser は、Chrome だけで使えます');
    const failOn = all.map((x) => failOnProblem(x.browser?.failOn)).find(Boolean); if (failOn) throw new AbortError(`項目 ${it.id} の ${failOn}`, ['書き方: npx anomalyhunt guide scenarios']);
    if (all.some((x) => x.launch) && (kind === 'chrome' || kind === 'safari-ios')) throw no('の launch は、アプリそのものを動かす実行先だけで使えます');
    if (all.some((x) => x.launch?.electronArgs) && (to.target?.kind !== 'electron' || to.target.path)) throw no('の launch.electronArgs は、Electron のアプリを entry で起動するときだけ使えます');
    if (all.some((x) => x.launch?.args) && kind === 'android-app') throw no('の launch.args は、android-app では使えません。env を使ってください');
  }
}

/** 設定の targets の形を、起動の前に確かめます */
export function checkTargets(config: Config) {
  if (!config.targets) return;
  if (config.views) throw new AbortError('設定に、targets と views の両方は書けません', ['使う実行先を targets に並べ、views を消してください', '書き方: npx anomalyhunt guide targets']);
  const names = Object.keys(config.targets); const hint = ['書き方: npx anomalyhunt guide targets'];
  if (!names.length) throw new AbortError('設定の targets に、実行先がありません', hint);
  for (const [name, t] of Object.entries(config.targets)) {
    const bad = (why: string) => new AbortError(`設定の targets.${name} ${why}`, hint);
    if (!/^[A-Za-z][\w-]*$/.test(name)) throw bad('の名前は、英字で始まる英数字・_・- だけにしてください');
    if (!Object.hasOwn(KINDS, t?.kind)) throw bad(`の kind は、${Object.keys(KINDS).join('・')} のどれかを書いてください`);
    if (isWeb(t) && !t.app) throw bad('に、開くアプリ（app: \'dev\' など）を書いてください');
    if (t.app && !config.app?.[t.app]) throw bad(`の app「${t.app}」が、設定の app にありません`);
    if (t.kind === 'chrome' && t.size && !['pc', 'mobile'].includes(t.size)) throw bad('の size は、pc か mobile にしてください');
    if ((t.kind === 'mac-app' || t.kind === 'ios-app') && !t.path?.endsWith('.app')) throw bad('の path に、.app の場所を書いてください');
    if ((t.kind === 'windows-app' || t.kind === 'linux-app') && !t.path) throw bad(`の path に、${t.kind === 'windows-app' ? '.exe' : '実行ファイルか AppImage'} の場所を書いてください`);
    if (t.kind === 'windows-app' && !/\.exe$/i.test(t.path)) throw bad('の path に、.exe の場所を書いてください');
    if (t.kind === 'android-app' && !t.path?.endsWith('.apk')) throw bad('の path に、.apk の場所を書いてください');
    if (t.kind === 'electron' && t.entry && t.path) throw bad('には、entry と path のどちらか片方だけを書いてください');
    if (t.kind === 'electron' && t.path && t.electronArgs?.length) throw bad('の electronArgs は、entry で起動するときだけ使えます。path とは一緒に書けません');
    if (t.kind === 'electron' && t.isolation && !['userData', 'home'].includes(t.isolation)) throw bad("の isolation は、'userData' か 'home' にしてください");
    if (t.kind !== 'chrome' && 'browser' in t) throw bad('の browser は、kind が chrome のときだけ使えます');
    if (t.kind !== 'chrome' && 'chromeArgs' in t) throw bad('の chromeArgs は、kind が chrome のときだけ使えます');
    const args = t.kind === 'chrome' && t.chromeArgs !== undefined && chromeArgsProblem(t.chromeArgs); if (args) throw bad(`の chromeArgs ${args}`);
    const failOn = t.kind === 'chrome' && failOnProblem(t.browser?.failOn); if (failOn) throw bad(`の ${failOn}`);
    const storage = t.storage ?? config.storage;
    if (typeof storage?.open !== 'function') continue; // 全体の確認で知らせる
    if (storage.kind === 'browser' && !isWeb(t)) throw bad('はアプリそのものを動かすので、保存先に browserStorage は使えません。アプリ自身の保存場所だけを使うなら appStorage を書いてください');
    if (storage.kind === 'app' && isWeb(t)) throw bad('はブラウザで動かすので、保存先に appStorage は使えません。ブラウザの中だけに保存するなら browserStorage を書いてください');
  }
}
