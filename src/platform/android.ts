import { execFile, spawn } from 'node:child_process';
import { access, readdir, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AbortError, delay } from '../core/errors.js';
import { freePort } from '../surfaces/ios-simulator.js';
import { OS, run as exec, type OsName } from './os.js';
import { buildTool } from './tools.js';

/** この名前のエミュレーターだけを使います。ほかのものには触れません。 */
export const AVD = 'Anomaly_Hunt';
export const RUNNER = 'jp.tomk79.anomalyhunt.runner';
/** SDK の道具の、実行ファイルの名前。Windows では、道具によって拡張子が違う */
export const toolName = (name: string, os: OsName = OS) => os !== 'windows' ? name : `${name}${/^(avdmanager|d8|apksigner)$/.test(name) ? '.bat' : '.exe'}`;
/** Windows のバッチファイルは、そのままでは起動できない。cmd に渡し、引数の記号を命令と受け取られないように囲む */
export function commandFor(file: string, args: string[], os: OsName = OS): [string, string[], { windowsVerbatimArguments?: boolean }] {
  if (os !== 'windows' || !/\.bat$/i.test(file)) return [file, args, {}];
  return ['cmd.exe', ['/d', '/s', '/v:off', '/c', `"${[file, ...args].map((a) => `"${a.replaceAll('"', '""')}"`).join(' ')}"`], { windowsVerbatimArguments: true }];
}
const run = (file: string, args: string[], options: Parameters<typeof exec>[2] = {}) => { const [command, all, more] = commandFor(file, args); return exec(command, all, { ...options, ...more, encoding: 'utf8', windowsHide: true }); };
const exists = (p: string) => access(p).then(() => true, () => false);
/** 同じ版の中では、Google Play のないものを先にする。Google Play のあるものは管理者の権限を使えず、配布用のアプリが保存したファイルを読めない */
const KINDS = ['google_apis', 'default', 'google_apis_playstore'];
export function pickImage(images: string[]): string | undefined {
  const parts = images.map((image) => { const [, api, kind] = image.split(';'), i = KINDS.indexOf(kind); return { image, api, rank: i < 0 ? KINDS.length : i }; });
  return parts.sort((a, b) => b.api.localeCompare(a.api, 'en', { numeric: true }) || a.rank - b.rank)[0]?.image;
}
const newest = (names: string[]) => names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);

/** Android Studio が SDK を置く、既定の場所 */
export const defaultSdk = (from: OsName = OS, home = os.homedir(), env: NodeJS.ProcessEnv = process.env) => from === 'macos' ? path.join(home, 'Library', 'Android', 'sdk') : from === 'windows' ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Android', 'Sdk') : path.join(home, 'Android', 'Sdk');
export async function sdk(): Promise<string> {
  for (const d of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, defaultSdk()]) if (d && await exists(path.join(d, 'platform-tools', toolName('adb'))) && await exists(path.join(d, 'emulator', toolName('emulator')))) return d;
  throw new AbortError('Android SDK が見つかりません', ['Android Studio を入れ、SDK Manager で Platform-Tools と Emulator を追加してください', '別の場所にあるときは、環境変数 ANDROID_HOME で指定してください'], 'preflight');
}
async function javaHome(): Promise<string> {
  const studio: Record<OsName, string[]> = {
    macos: ['/Applications/Android Studio.app/Contents/jbr/Contents/Home'],
    windows: [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Android', 'Android Studio', 'jbr')],
    linux: ['/opt/android-studio/jbr', '/usr/local/android-studio/jbr', path.join(os.homedir(), 'android-studio', 'jbr'), '/snap/android-studio/current/jbr'],
  };
  // PATH にある javac は、本体を指すリンクのことが多い
  const onPath = async () => { for (const d of (process.env.PATH ?? '').split(path.delimiter)) { const at = d && await realpath(path.join(d, toolName('javac'))).catch(() => ''); if (at && await exists(path.join(path.dirname(at), toolName('keytool')))) return path.dirname(path.dirname(at)); } return ''; };
  for (const f of [async () => process.env.JAVA_HOME ?? '', async () => OS === 'macos' ? (await run('/usr/libexec/java_home', ['-v', '11+'])).stdout.trim() : '', ...studio[OS].map((d) => async () => d), ...(OS === 'macos' ? [] : [onPath])]) { const d = await f().catch(() => ''); if (d && await exists(path.join(d, 'bin', toolName('javac')))) return d; }
  throw new AbortError('Java の開発キット（JDK 11 以上）が見つかりません', ['Android Studio か、JDK を入れてください'], 'preflight');
}
/** 専用のエミュレーターを作ったり消したりする道具の場所 */
export const avdmanager = async () => path.join(await sdk(), 'cmdline-tools', 'latest', 'bin', toolName('avdmanager'));
export const avds = async () => (await run(path.join(await sdk(), 'emulator', toolName('emulator')), ['-list-avds'])).stdout.split('\n').map((l) => l.trim());

/** 専用のエミュレーターを作ります。コマンドで明示したときと、ないと分かって人が認めたときだけ呼ばれます。 */
export async function createEmulator(wanted?: string): Promise<string> {
  const root = await sdk(); const tool = await avdmanager(), remove = `${tool} delete avd -n ${AVD}`;
  if ((await avds()).includes(AVD)) { if (wanted) throw new AbortError(`「${AVD}」はすでにあります`, [`別のシステムイメージで作り直すときは、先に消してください: ${remove}`], 'preflight'); return `「${AVD}」はすでにあります`; }
  const images: string[] = []; const base = path.join(root, 'system-images'); const cpu = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
  for (const api of await readdir(base).catch(() => [])) for (const kind of await readdir(path.join(base, api)).catch(() => [])) if (/^android-\d+(\.\d+)?$/.test(api) && !/tv|wear|auto|xr/.test(kind) && await exists(path.join(base, api, kind, cpu))) images.push(`system-images;${api};${kind};${cpu}`);
  const image = wanted ? images.find((i) => i === wanted) : pickImage(images);
  if (wanted && !image) throw new AbortError(`システムイメージ「${wanted}」がありません`, images.length ? ['使えるもの:', ...images] : [`Android Studio の SDK Manager で、${cpu} のシステムイメージを追加してください`], 'preflight');
  if (!image) throw new AbortError('Android のシステムイメージがありません', [`Android Studio の SDK Manager で、${cpu} のシステムイメージを追加してください`], 'preflight');
  if (!await exists(tool)) throw new AbortError('avdmanager がありません', ['Android Studio の SDK Manager で、Command-line Tools (latest) を追加してください'], 'preflight');
  await run(tool, ['create', 'avd', '-n', AVD, '-k', image, '-d', 'pixel_6'], { env: { ...process.env, JAVA_HOME: await javaHome() }, timeout: 120_000 });
  return `「${AVD}」を作りました（${image}）。消すときは: ${remove}${image.includes('playstore') ? '\n配布用のアプリが保存したファイルも読むなら、Google Play のないシステムイメージが要ります（npx anomalyhunt guide targets）' : ''}`;
}

export class Adb {
  constructor(private bin: string, readonly serial: string) {}
  run(...args: string[]) { return run(this.bin, ['-s', this.serial, ...args], { timeout: 180_000, maxBuffer: 32 << 20 }).then((r) => r.stdout); }
  /** 環境変数の値などが、プロセスの一覧や、失敗したときのエラーの文に出ないように、命令は標準入力で渡す */
  shell(...args: string[]) {
    const p = run(this.bin, ['-s', this.serial, 'shell', 'sh'], { timeout: 180_000, maxBuffer: 32 << 20 });
    p.child.stdin!.on('error', () => {}); p.child.stdin!.end(`${args.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(' ')} </dev/null\n`);
    return p.then((r) => r.stdout);
  }
  raw(...args: string[]) { return new Promise<Buffer>((ok, ng) => execFile(this.bin, ['-s', this.serial, 'exec-out', ...args], { encoding: 'buffer', maxBuffer: 64 << 20, timeout: 30_000 }, (e, out) => e ? ng(e) : ok(out))); }
  spawn(...args: string[]) { return spawn(this.bin, ['-s', this.serial, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); }
  /** 署名が違うか古い版が残っていると、上書きできない。専用のエミュレーターなので、そのアプリだけを消して入れ直す */
  async install(apk: string, id: string) {
    try { await this.run('install', '-r', '-t', '-d', apk); }
    catch (e: any) { if (!/INSTALL_FAILED_(UPDATE_INCOMPATIBLE|VERSION_DOWNGRADE)/.test(`${e.stdout}${e.stderr}`) || !await this.isOurs()) throw e; await this.run('uninstall', id); await this.run('install', '-t', apk); }
  }
  async isOurs() { return (await this.run('emu', 'avd', 'name').catch(() => '')).split('\n')[0].trim() === AVD; }
}
/** 専用のエミュレーターにつなぎます。動いていなければ起動します。 */
export async function connectEmulator(headless = false): Promise<{ adb: Adb; /** ここで起動した場合だけ。終わったら止める */ stop?: () => void }> {
  const root = await sdk(); const bin = path.join(root, 'platform-tools', toolName('adb'));
  const running = (await run(bin, ['devices'])).stdout.split('\n').map((l) => l.split('\t')[0]).filter((s) => s.startsWith('emulator-'));
  for (const s of running) { const adb = new Adb(bin, s); if (await adb.isOurs()) return { adb }; }
  let port = 5600; for (; port < 5680 && running.includes(`emulator-${port}`); port += 2);
  const adb = new Adb(bin, `emulator-${port}`); let log = '';
  const child = spawn(path.join(root, 'emulator', toolName('emulator')), ['-avd', AVD, '-port', String(port), '-no-audio', '-no-boot-anim', ...(headless ? ['-no-window'] : [])], { detached: OS !== 'windows', env: { ...process.env, ...(OS === 'linux' && process.env.DISPLAY ? { QT_QPA_PLATFORM: 'xcb' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) { s.on('data', (d) => { log = (log + d).slice(-2000); }); (s as any).unref?.(); } child.unref();
  // 起動の途中で終わっても、エミュレーターを残さない
  // Windows の emulator.exe は、本体を別のプロセスで動かす。止めても残るので、本体に終わるように頼む
  const stop = () => { if (child.exitCode === null) { if (OS === 'windows') spawn(bin, ['-s', adb.serial, 'emu', 'kill'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); else child.kill(); } }; process.once('exit', stop);
  for (const until = Date.now() + 300_000; ;) {
    if (child.exitCode !== null || Date.now() > until) { stop(); process.off('exit', stop); throw new AbortError('専用のエミュレーターを起動できませんでした', [log.trim().split('\n').slice(-3).join('\n')], 'preflight'); }
    if ((await adb.shell('getprop', 'sys.boot_completed').catch(() => '')).trim() === '1' && await adb.isOurs()) break;
    await delay(1000);
  }
  return { adb, stop: () => { process.off('exit', stop); stop(); } };
}
export async function buildTools(): Promise<string> {
  const base = path.join(await sdk(), 'build-tools'); const v = newest((await readdir(base).catch(() => [])).filter((x) => /^\d/.test(x)));
  if (!v) throw new AbortError('Android の Build-Tools がありません', ['Android Studio の SDK Manager で追加してください'], 'preflight'); return path.join(base, v);
}
async function platformName(): Promise<string> {
  const platform = newest((await readdir(path.join(await sdk(), 'platforms')).catch(() => [])).filter((p) => /^android-\d+(\.\d+)?$/.test(p) && parseFloat(p.slice(8)) >= 33));
  if (!platform) throw new AbortError('Android の SDK Platform（33 以上）がありません', ['Android Studio の SDK Manager で追加してください'], 'preflight'); return platform;
}
/** 操作役のビルドに要るものが、そろっているか */
export async function checkBuildTools() { await javaHome(); await buildTools(); await platformName(); }
/** 操作役の APK を、Gradle を使わずにビルドします */
export async function buildRunner(projectDir: string): Promise<string> {
  const root = await sdk(), bt = await buildTools(), java = await javaHome(); const env = { ...process.env, JAVA_HOME: java, PATH: `${path.join(java, 'bin')}${path.delimiter}${process.env.PATH}` };
  const platform = await platformName();
  const jar = path.join(root, 'platforms', platform, 'android.jar');
  const dir = await buildTool(projectDir, 'android', `${bt} ${platform}`, async (src, out) => {
    const go = (cmd: string, ...args: string[]) => run(cmd, args, { cwd: out, env, timeout: 120_000 });
    const sources = (await readdir(src)).filter((f) => f.endsWith('.java')).map((f) => path.join(src, f));
    await go(path.join(java, 'bin', toolName('javac')), '-encoding', 'UTF-8', '-nowarn', '-source', '11', '-target', '11', '-classpath', jar, '-d', 'classes', ...sources);
    const classes = (await readdir(path.join(out, 'classes'), { recursive: true })).filter((f) => f.endsWith('.class')).map((f) => path.join('classes', f));
    await go(path.join(bt, toolName('d8')), '--min-api', '26', '--lib', jar, '--output', '.', ...classes);
    await go(path.join(bt, toolName('aapt2')), 'compile', '--dir', path.join(src, 'res'), '-o', 'res.zip');
    await go(path.join(bt, toolName('aapt2')), 'link', '-I', jar, '--manifest', path.join(src, 'AndroidManifest.xml'), '-o', 'raw.apk', 'res.zip');
    // zip のない OS もあるので、JDK の道具で足す
    await go(path.join(java, 'bin', toolName('jar')), 'ufM', 'raw.apk', 'classes.dex'); await go(path.join(bt, toolName('zipalign')), '-f', '4', 'raw.apk', 'runner.apk');
    // エミュレーターに入れるためだけの、使い捨ての署名
    await go(path.join(java, 'bin', toolName('keytool')), '-genkeypair', '-keystore', 'k.jks', '-storepass', 'anomalyhunt', '-alias', 'k', '-keyalg', 'RSA', '-validity', '10000', '-dname', 'CN=anomalyhunt');
    await go(path.join(bt, toolName('apksigner')), 'sign', '--ks', 'k.jks', '--ks-pass', 'pass:anomalyhunt', 'runner.apk');
  });
  return path.join(dir, 'runner.apk');
}
export { freePort };
