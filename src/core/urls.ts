const HIDDEN = '（伏せた値）';
/** ? や # の後ろの、値だけを伏せます。トークンなどが入ることがある。名前の付いていないものは、全部を伏せます */
const veil = (s: string) => s.split('&').map((p) => p.includes('=') ? `${p.slice(0, p.indexOf('='))}=${HIDDEN}` : p && HIDDEN).join('&');
/** 文の中の URL から、? や # より後ろと、認証の情報を除く。トークンなどが入ることがある */
export const plainUrls = (text: string) => text.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s"<>]+/gi, (x) => URL.canParse(x) ? x.replace(/[?#].*/, '').replace(/\/\/[^/]*@/, '//') : x.replace(/:\/\/.*/, '://…'));
/** 人に見せる URL。クエリーと # の中の値、認証の情報を伏せます。# で画面を分けるアプリのために、#/ で始まる場所は残します */
export function shownUrl(url: string): string {
  // 場所の中にも、;jsessionid=… のような値が入ることがある
  const named = (s: string) => s.replace(/([^/;&=]+)=[^/;&]*/g, `$1=${HIDDEN}`);
  const [, head, query, hash] = /^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s.exec(url)!;
  const [place, more] = hash === undefined ? [] : /^!?\//.test(hash) ? [named(hash.replace(/\?.*/s, '')), /\?(.*)/s.exec(hash)?.[1]] : [hash && (hash.includes('=') ? veil(hash) : HIDDEN)];
  return `${head.replace(/;[^/]*/g, named).replace(/^([a-z][a-z\d+.-]*:\/\/)[^/]*@/i, '$1')}${query === undefined ? '' : `?${veil(query)}`}${place === undefined ? '' : `#${place}${more === undefined ? '' : `?${veil(more)}`}`}`;
}

/** いまの URL が、書かれたものに合うか。'/' で始まればパス、URL ならその全体、正規表現なら URL の一部と比べます。? と # は、書いたときだけ比べます */
export function urlMatches(want: string | RegExp, now: string): boolean {
  if (want instanceof RegExp) return new RegExp(want.source, want.flags.replace(/[gy]/g, '')).test(now);
  if (!URL.canParse(now) || !URL.canParse(want, now)) return false; const a = new URL(want, now), b = new URL(now), path = want.startsWith('/') && !want.startsWith('//');
  return (path || a.host === b.host && a.protocol === b.protocol) && a.pathname === b.pathname && (!want.includes('?') || a.search === b.search) && (!want.includes('#') || a.hash === b.hash);
}
export const urlWritten = (want: unknown): want is string | RegExp => want instanceof RegExp || typeof want === 'string' && (want.startsWith('/') && !want.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(want) && URL.canParse(want));

/** 通信の宛先の書き方（* は / 以外、** はすべて、{a,b} はどれか）を、正規表現に直します。browser.routes と同じ読み方をします */
export function globToRegExp(text: string): RegExp {
  // 決して合わない書き方は、効いていないと気づけない
  const url = /^(https?:\/\/[^/?#*{\\]*)(.*)$/is.exec(text), bad = (why: string) => new Error(`宛先の「${text}」は使えません。${why}`);
  if (!/^(\*|\{|[a-z][a-z\d+.-]*:\/\/)/i.test(text)) throw bad("'http://localhost:3000/**' か '**/api/*' のように書いてください"); if (/\/\.\.?(\/|$)/.test(text)) throw bad('. と .. は書けません');
  // ブラウザが知らせる URL は、ホスト名が小文字で、既定のポートがなく、日本語などが %E3… の形になっている
  let glob = text; if (url) { const whole = !/^[*{\\]/.test(url[2]); if (whole && !URL.canParse(url[1])) throw bad('URL として読めません'); glob = (whole ? new URL(url[1]).origin : url[1].toLowerCase()) + (url[2] || '/'); }
  glob = glob.replace(/[^\x21-\x7e]+/g, encodeURIComponent);
  let out = '', group = false;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '\\' && i + 1 < glob.length) { out += literal(glob[++i]); continue; }
    if (c === '*') {
      const before = glob[i - 1]; let n = 1; while (glob[i + 1] === '*') { n++; i++; }
      if (n === 1) out += '[^/]*'; else if (glob[i + 1] === '/') { out += before === '/' ? '(?:.+/|)' : '(?:.*/)'; i++; } else out += '.*';
      continue;
    }
    if (c === '{' && !group) { group = true; out += '(?:'; } else if (c === '}' && group) { group = false; out += ')'; } else if (c === ',' && group) out += '|'; else out += literal(c);
  }
  if (group) throw bad('{ が、閉じていません');
  return new RegExp(`^${out}$`, 's');
}
const literal = (c: string) => /[$^+.*()|\\?{}[\]/]/.test(c) ? `\\${c}` : c;
