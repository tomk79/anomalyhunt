import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { WindowsAppTarget } from '../types.js';
import { AbortError, delay } from '../core/errors.js';
import { assertExecutable, bareName } from '../platform/bundle.js';
import { homeEnv } from '../platform/home.js';
import { AgentHelper, windowsHelper } from '../platform/helper.js';
import { killGroup, run } from '../platform/os.js';
import { placesOf, snapshot, watchAlso } from '../platform/snapshot.js';
import { DesktopAppSurface } from './desktop-app.js';

/** Windows のアプリ（Tauri・WPF・WinForms・Win32 など） */
export class WindowsAppSurface extends DesktopAppSurface<WindowsAppTarget> {
  readonly view = 'windows-app';
  protected readonly title = 'Windows のアプリ';
  protected readonly separate = ['アプリの識別子（Tauri の identifier など）が、実行ファイルの名前と違うときは、実行先の identifier に書いてください', 'MSIX（Microsoft Store の形）のアプリは、保存先を分けられません。テスト用には、包む前の .exe を指定してください'];
  protected async locate() {
    const exe = path.resolve(this.dir, this.target.path); await assertExecutable(exe);
    if (/[\\/]WindowsApps[\\/]/i.test(exe)) throw new AbortError('MSIX（Microsoft Store の形）のアプリは、普段のデータと保存先を分けられないため、中止しました', [this.separate[1]], 'safety');
    return { exe, names: [...new Set([...[this.target.identifier ?? []].flat(), bareName(exe)])] };
  }
  /** WebView2 は、読み上げソフトを見つけたときだけ、画面の中身を部品として伝える。始めから伝えさせる */
  protected async surroundings(home: string) { await this.redirected(home); this.runner = await windowsHelper(this.dir); return { ...await homeEnv(home), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${this.target.env?.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS ?? process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS ?? ''} --force-renderer-accessibility`.trim() }; }
  private checked = false; private low = '';
  /** LocalLow は、環境変数に従わないので、環境変数から推し量った場所とは限らない。OS の答える場所を見張る */
  protected override async survey() { if (this.low) return; const { LocalLow: low } = await this.helper!.call<Record<string, string>>('folders'); if (low) { this.low = low; watchAlso(low); } }
  /** アプリの多くは、保存先を環境変数ではなく OS に尋ねる。差し替えた環境で OS が答える場所を、アプリを起動する前に確かめる */
  private async redirected(home: string) {
    if (this.checked) return; const probe = await AgentHelper.start(this.dir, await homeEnv(home));
    try {
      const told = await probe.call<Record<string, string>>('folders'), inside = (p: string) => !!p && !path.relative(home, p).startsWith('..') && !path.isAbsolute(path.relative(home, p));
      // LocalLow だけは、環境変数に従わない。使うアプリは少ないので、このアプリの普段のデータがなければ進む。新しく書かれたら、見張り（UsualData）が気づく
      const { low } = this, kept = !!low && path.relative(low, told.LocalLow || path.sep) === '', own = kept ? [...(await snapshot((await placesOf(this.program.names)).filter((p) => !path.relative(low, p).startsWith('..') && !path.isAbsolute(path.relative(low, p)))) ?? new Map([[low, '']])).keys()][0] : undefined;
      if (own) throw new AbortError(`このアプリは、保存先をテスト専用のものに変えられない場所（LocalLow）を使っているため、起動せずに中止しました。\n理由: 普段のデータがあります（${own}）`, ['テスト用のユーザーや、仮想マシンの Windows で動かせば、普段のデータに触れずに確かめられます'], 'safety');
      const out = Object.entries(told).filter(([k, p]) => !inside(p) && !(k === 'LocalLow' && kept)); // 見張っていない場所なら、進まない
      if (out.length || !Object.keys(told).length) throw new AbortError(`この Windows では、アプリの保存先をテスト専用のものに変えられないため、起動せずに中止しました。\n理由: ホームフォルダを差し替えても、OS の答える保存先が変わりません（${out.map(([k, p]) => `${k}: ${p || '不明'}`).join('、')}）`, ['ウェブの画面でもあるアプリなら、画面は chrome の実行先で確かめられます'], 'safety');
      this.checked = true;
    } finally { probe.close(); }
  }
  /** 普段のデータのファイルを開いていないか。WebView2 の保存先は、起動の引数からも分かる */
  protected async opened(names: string[]) {
    const files = await snapshot(await placesOf(names)); if (!files) throw new Error('普段のデータのファイルが多すぎて、開いていないかを確かめられません');
    const held = await this.ask<string | null>('holders', { files: [...files.keys()] }); if (held) return held;
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $mine = @(${(await this.ask<number[]>('family')).join(',')}); Get-CimInstance Win32_Process | Where-Object { $mine -contains $_.ProcessId } | ForEach-Object { '>' + $_.CommandLine }`;
    const { stdout } = await run('powershell', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 30_000 }); if (!stdout.includes('>')) throw new Error('アプリのプロセスを確かめられません');
    const home = this.folder.dir.toLowerCase() + path.sep;
    return [...stdout.matchAll(/--user-data-dir=(?:"([^"]+)"|(\S+))/g)].map((m) => m[1] ?? m[2]).find((d) => !(path.resolve(d).toLowerCase() + path.sep).startsWith(home));
  }
  private runner = '';
  /** 間に立つプログラムが先に終わると、親子の番号ではたどれない。OS の入れ物（Job Object）に入れて起動し、中のものをまとめて調べ、止める */
  protected override run(exe: string, args: string[], env: Record<string, string>): ChildProcess { return spawn(this.runner, ['run', exe, ...args], { cwd: this.dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
  protected override async appeared() { return await this.ask<boolean>('job').catch(() => false) && super.appeared(); }
  protected override async stopRest() { return !await this.helper?.call<number>('sweep', { pid: this.child!.pid }); }
  /** Windows には、終わるように頼む合図がない。ウィンドウを閉じて待ち、応えなければ止める */
  protected override async finish(c: ChildProcess) {
    await this.ask('quit').catch(() => {}); for (let i = 0; i < 30 && this.running; i++) await delay(100);
    if (this.running) await killGroup(c);
  }
}
