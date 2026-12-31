import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** Chrome と Electron の、Linux での画面のつなぎ方。位置が分かり、枠を重ねられるように、Wayland でも XWayland を使う */
export const linuxBrowserArgs = (x11: boolean) => [`--ozone-platform=${x11 ? 'x11' : 'wayland'}`];
export const SANDBOX_HINTS = ['この OS の設定では、ブラウザのサンドボックスを使えません。配布元のパッケージ（.deb・.rpm）で入れた Google Chrome なら使えます', '公式の説明: https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md'];
/** この Electron の本体が、サンドボックスを使えるか。npm で入れたものは、OS の設定によって使えない */
export async function sandboxWorks(binary: string): Promise<boolean> {
  if (process.getuid?.() === 0) return false;
  // 管理者のもので、その権限で動く補助のプログラムがあれば、OS の設定に関わらず使える
  const helper = await stat(path.join(path.dirname(binary), 'chrome-sandbox')).catch(() => null); if (helper && helper.uid === 0 && helper.mode & 0o4000) return true;
  const read = (f: string) => readFile(`/proc/sys/${f}`, 'utf8').then((s) => s.trim(), () => '');
  if (await read('kernel/unprivileged_userns_clone') === '0' || await read('user/max_user_namespaces') === '0') return false;
  return await read('kernel/apparmor_restrict_unprivileged_userns') !== '1' || !await access('/sys/kernel/security/apparmor').then(() => true, () => false);
}
