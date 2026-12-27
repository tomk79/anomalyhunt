import type { UiNode } from './tree.js';

/** iOS は、WebView の中の部品の多くを「その他」として伝えます。名前と値の付き方から、役割を補います。 */
export function webRoles(root: UiNode, inWeb = false): UiNode {
  const web = inWeb || root.role === 'webview';
  if (web) root.children.forEach((n, i, all) => { if (!n.role) guess(n, all[i + 1]); });
  for (const c of root.children) webRoles(c, web);
  if (web && !root.role && root.children.some((c) => c.role === 'listitem')) root.role = 'list';
  return root;
}
function guess(n: UiNode, next?: UiNode) {
  const value = n.value ?? ''; if (!n.name || value.endsWith('%')) return; // 値が % のものは、スクロールバー
  if (!n.children.length) {
    if (!value) return;
    // ラジオボタンは、すぐ後ろに同じ名前の文字が続く
    if (/^[01]$/.test(value) && next?.role === 'text' && next.name === n.name) n.role = 'radio';
    else n.role = /^\d+\.\d\d$/.test(value) ? 'progressbar' : 'combobox';
    return;
  }
  // 「確認, Webダイアログ」のように、種類の名前が端末の言語で付く
  const kind = n.name.match(/^(?:(.*), )?(?:(web ?(?:警告)?ダイアログ|web (?:alert )?dialog)|(ナビゲーション|navigation))$/i);
  if (kind) { n.role = kind[2] ? 'dialog' : 'navigation'; n.name = kind[1] ?? ''; return; }
  // 中の文字から自動で付いた名前だけが、見出しと一覧の項目のしるしになる。人が付けた名前（aria-label）は別のもの
  const first = n.children.find((c) => c.role === 'text')?.name; if (!first || !n.name.startsWith(first)) return;
  if (/^[1-6]$/.test(value)) n.role = 'heading'; else if (!value) n.role = 'listitem';
}
