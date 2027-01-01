import type { Browser } from 'playwright-core';

/** 値をコンマで並べる引数。Chrome は後ろの1つしか使わないので、つなげて1つにする */
const LISTS = ['disable-features', 'enable-features', 'blink-settings'];
const PLACED = 'ウィンドウの位置と大きさは、anomalyhunt が決めます（表示の大きさは、browser.viewport か t.setWindow で変えられます）';
const SCREEN = '画面のつなぎ方は、anomalyhunt が決めます。変えると、枠の位置がずれます';
const PROFILE = '普段のデータに触れないように、anomalyhunt が、使い捨てのプロファイルで起動します';
const DEBUG = 'ブラウザを操作するための接続は、anomalyhunt が決めます';
/** 書かれると、動作か安全の仕組みが壊れる引数と、その理由 */
const REFUSED: [RegExp, string][] = [
  [/sandbox|^(no-zygote|single-process|in-process-gpu)$|-cmd-prefix$|-launcher$|^browser-subprocess-path$/, 'ブラウザの安全の仕組み（サンドボックス）は外せません'],
  [/^(user-data-dir|profile-directory|guest|incognito|password-store|use-mock-keychain)$/, PROFILE],
  [/^remote-(debugging|allow-origins)|^enable-automation$/, DEBUG],
  [/^(type|version|product-version|help)$/, 'ブラウザとして起動しなくなります'],
  [/^(window-(position|size|workspace)|start-(maximized|fullscreen)|kiosk|app|app-id|auto-open-devtools-for-tabs)$/, PLACED],
  [/^(class|name|ozone-platform(-hint)?|force-device-scale-factor|high-dpi-support)$/, SCREEN],
  [/^(headless|no-startup-window)$/, '画面を出すかどうかは、--headless で選びます'],
];
const nameOf = (arg: string) => /^--([a-z\d][a-z\d-]*)(?:=|$)/.exec(arg)?.[1];
const valueOf = (arg: string) => arg.slice(arg.indexOf('=') + 1).split(',').map((x) => x.trim()).filter(Boolean);

/** 実行先の chromeArgs に、使えないものがあれば、その理由 */
export function chromeArgsProblem(args: unknown): string | undefined {
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return 'は、文字の配列で書いてください（例: [\'--lang=ja\']）';
  const seen = new Set<string>();
  for (const arg of args as string[]) {
    // 「-」1つや「/」で始まる書き方と、大文字の混じった名前も、OS によっては同じ引数とみなされる。見逃さないように、書き方を1つに決める
    const name = nameOf(arg); if (!name) return `の「${arg}」は使えません。'--名前' か '--名前=値' の形で、名前は小文字で書いてください`;
    const why = REFUSED.find(([re]) => re.test(name))?.[1]; if (why) return `に、--${name} は書けません。${why}`;
    if (LISTS.includes(name)) { if (!arg.includes('=')) return `の --${name} に、値を書いてください`; if (/sandbox|appcontainer/i.test(arg)) return `の --${name} に、サンドボックスの機能は書けません`; continue; }
    if (seen.has(name)) return `に、--${name} が2つあります。Chrome は後ろの1つしか使わないので、1つにまとめてください`; seen.add(name);
  }
  return undefined;
}
/** 起動の引数を、決まった順に並べます。usual は、Playwright が既定で付けるもの。同じ名前で値を並べる引数は、既定のものも含めてつなげます */
export function mergeChromeArgs(own: string[], given: string[], usual: string[]): string[] {
  const all = [...own, ...given], rest = all.filter((a) => !LISTS.includes(nameOf(a) ?? ''));
  return [...rest, ...LISTS.flatMap((name) => {
    const of = (list: string[]) => list.filter((a) => nameOf(a) === name); if (!of(all).length) return [];
    return [`--${name}=${[...new Set([...of(usual), ...of(all)].flatMap(valueOf))].join(',')}`];
  })];
}
/** Playwright が既定で付ける引数を、起動したブラウザに尋ねます。--enable-automation を付けて起動したときだけ答えます */
export async function usualArgs(browser: Browser): Promise<string[]> {
  const s = await browser.newBrowserCDPSession();
  const { arguments: all } = await s.send('Browser.getBrowserCommandLine'); return all.filter((a) => LISTS.includes(nameOf(a) ?? ''));
}
