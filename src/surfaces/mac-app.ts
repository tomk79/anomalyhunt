import os from 'node:os';
import path from 'node:path';
import type { MacAppTarget } from '../types.js';
import { AbortError } from '../core/errors.js';
import { appNames, bareName, executableOf } from '../platform/bundle.js';
import { homeEnv } from '../platform/home.js';
import { run } from '../platform/os.js';
import { DesktopAppSurface } from './desktop-app.js';

/** macOS のアプリ（Tauri など） */
export class MacAppSurface extends DesktopAppSurface<MacAppTarget> {
  readonly view = 'mac-app';
  protected readonly title = 'macOS のアプリ';
  protected readonly separate = ['テスト用に、別の識別子（CFBundleIdentifier）でビルドする方法もあります'];
  protected async locate() {
    const app = path.resolve(this.dir, this.target.path), names = await appNames(app), exe = await executableOf(app);
    const { stdout } = await run('codesign', ['-d', '--entitlements', '-', '--xml', app]).catch(() => ({ stdout: '' }));
    if (/com\.apple\.security\.app-sandbox<\/key>\s*<true/.test(stdout)) throw new AbortError('App Sandbox が有効なアプリは、普段のデータと保存先を分けられないため、中止しました', ['App Sandbox を外した、テスト用のビルドを指定してください'], 'safety');
    return { exe, names };
  }
  protected surroundings(home: string) { return homeEnv(home); }
  protected async opened(names: string[]) {
    const { stdout } = await run('lsof', ['-nP', '-w', '-p', String(this.child!.pid), '-Fn']).catch((e) => ({ stdout: String(e.stdout ?? '') }));
    const files = stdout.split('\n').filter((l) => l.startsWith('n/')).map((l) => l.slice(1)); if (!files.length) throw new Error('アプリが開いているファイルを確かめられません');
    const usual = path.join(os.homedir(), 'Library'), [id, name = bareName(this.target.path)] = names;
    return files.find((f) => f.startsWith(`${usual}/`) && !f.startsWith(this.folder.dir) && (f.includes(id) || f.includes(`/${name}/`)));
  }
}
