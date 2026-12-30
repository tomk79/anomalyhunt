/**
 * ページの中で実行する関数。文字列にして外から送るので、外側の変数や import を使えません。
 * 製品のページには何も残しません。
 */
export function inPage(op: 'find' | 'reveal' | 'select' | 'clearFocused' | 'insertText' | 'tapAt' | 'focused' | 'paste' | 'shows' | 'clearData' | 'setPicker', target?: any, arg?: any): any {
  const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    return (el as any).checkVisibility ? (el as any).checkVisibility({ opacityProperty: true, visibilityProperty: true }) : getComputedStyle(el).visibility === 'visible';
  };
  const kids = (n: any): Element[] => [...(n.shadowRoot ? n.shadowRoot.children : []), ...(n.children ?? [])];
  const all = (root: any): Element[] => {
    const out: Element[] = []; const stack = kids(root).reverse();
    while (stack.length) { const e = stack.pop()!; out.push(e); stack.push(...kids(e).reverse()); }
    return out;
  };
  /** 1文字ずつ打つと、桁が合わなくなったり、動かなかったりする欄 */
  const PICKERS = ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'];
  /** ラベルなどを指していれば、その欄。ラベルに欄がいくつあっても、欄そのものを指していれば、それ自身 */
  const fieldOf = (el: any): any => /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName) ? el : el.closest?.('label')?.control ?? el;
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role'); if (explicit) return explicit.split(' ')[0];
    const tag = el.tagName.toLowerCase(); const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'input') {
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox' || type === 'radio') return type;
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      return type === 'hidden' ? '' : 'textbox';
    }
    // ページ全体のものだけが、バナーとフッターの役割を持つ
    if (tag === 'header' || tag === 'footer') return el.parentElement?.closest('article,aside,main,nav,section') ? '' : tag === 'header' ? 'banner' : 'contentinfo';
    if (tag === 'section' || tag === 'form') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? tag === 'form' ? 'form' : 'region' : '';
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    return ({ button: 'button', summary: 'button', textarea: 'textbox', select: 'combobox', option: 'option', ul: 'list', ol: 'list', li: 'listitem', img: 'img', dialog: 'dialog', nav: 'navigation', main: 'main', table: 'table', tr: 'row', td: 'cell', th: 'columnheader', progress: 'progressbar', iframe: 'iframe', article: 'article', aside: 'complementary', search: 'search', figure: 'figure', hr: 'separator', output: 'status', meter: 'meter', fieldset: 'group', details: 'group', p: 'paragraph', blockquote: 'blockquote', menu: 'list' } as Record<string, string>)[tag] ?? '';
  };
  const labelOf = (el: any): string => {
    const ids = el.getAttribute('aria-labelledby');
    if (ids) return norm(ids.split(/\s+/).map((i: string) => (el.getRootNode() as Document).getElementById?.(i)?.textContent ?? '').join(' '));
    const aria = norm(el.getAttribute('aria-label')); if (aria) return aria;
    if (el.labels?.length) return norm([...el.labels].map((l: Element) => l.textContent).join(' '));
    return '';
  };
  const nameOf = (el: any): string => {
    const label = labelOf(el); if (label) return label;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(el.type)) return norm(el.value);
    if (tag === 'img') return norm(el.alt);
    if (['input', 'textarea', 'select'].includes(tag)) return norm(el.placeholder || el.title);
    const text = norm(el.innerText ?? el.textContent);
    return text || norm([...el.querySelectorAll('img[alt]')].map((i: any) => i.alt).join(' ')) || norm(el.title);
  };
  // 見た目を差し替えたチェックボックスなどは、本体が見えないので、ラベルの位置を使う
  const boxOf = (el: any): Element | null => shown(el) ? el : ([...(el.labels ?? [])].find(shown) as Element) ?? null;
  const prefer = (els: Element[], get: (e: Element) => string, want: string, only = false) => {
    const w = norm(want); const exact = els.filter((e) => get(e) === w);
    return exact.length || only ? exact : els.filter((e) => get(e).includes(w));
  };
  const byText = (els: Element[], want: string, only = false) => {
    const w = norm(want); const plain = (e: any) => norm(e.innerText ?? e.textContent);
    const has = (e: any) => norm(e.textContent).includes(w) || norm(e.innerText).includes(w) || (e.shadowRoot && norm(e.shadowRoot.textContent).includes(w));
    const hit = els.filter((e) => !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(e.tagName) && has(e));
    // 全体の一致では、一致したもののうち内側のものを選ぶ
    if (only) { const same = hit.filter((e) => plain(e) === w); return same.filter((e) => !kids(e).some((k) => same.includes(k))); }
    return hit.filter((e) => !kids(e).some((k) => hit.includes(k)) && plain(e).includes(w));
  };
  const query = (t: any): Element[] => {
    let roots: any[] = [document];
    if (t.within) roots = query(t.within);
    let els = [...new Set(roots.flatMap(all))].filter((e) => boxOf(e));
    if ('any' in t) {
      const pressable = ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'option', 'switch'];
      const w = norm(t.any);
      const named = els.filter((e) => pressable.includes(roleOf(e)) && nameOf(e) === w);
      return named.length ? named : prefer(byText(els, t.any), (e) => norm((e as any).innerText ?? e.textContent), t.any);
    }
    // 部品の内側（shadow DOM）は querySelectorAll が探さないので、内側のものには1つずつ当てはめる
    if (t.css !== undefined) { const m = new Set(roots.flatMap((r) => [...r.querySelectorAll(t.css)])); els = els.filter((e) => m.has(e) || (e.getRootNode() instanceof ShadowRoot && e.matches(t.css))); }
    if (t.testId !== undefined) els = els.filter((e) => e.getAttribute('data-testid') === t.testId);
    if (t.role) els = els.filter((e) => roleOf(e) === t.role);
    if (t.label !== undefined) {
      const fields = els.filter((e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || (e as any).isContentEditable || ['textbox', 'combobox', 'searchbox', 'checkbox', 'radio', 'switch'].includes(roleOf(e)));
      const l = prefer(fields, labelOf, t.label, t.exact);
      els = l.length ? l : prefer(fields, (e) => norm(e.getAttribute('placeholder')), t.label, t.exact);
    }
    if (t.name !== undefined) els = prefer(els, nameOf, t.name, t.exact);
    if (t.text !== undefined) els = t.role || t.css || t.testId ? els.filter((e) => { const s = norm((e as any).innerText ?? e.textContent), w = norm(t.text); return t.exact ? s === w : s.includes(w); }) : byText(els, t.text, t.exact);
    return t.nth !== undefined ? els.slice(t.nth, t.nth + 1) : els;
  };
  const setValue = (el: any, value: string) => {
    if (el.isContentEditable) { el.textContent = value; }
    else {
      // React などが値の変化に気づけるように、本来の setter を通す
      const proto = Object.getPrototypeOf(el);
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const active = (): any => { let a: any = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
  if (op === 'focused') { const a = active(); return a && (a.isContentEditable || (/^(INPUT|TEXTAREA)$/.test(a.tagName) && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file'].includes(a.type))) ? { secret: a.type === 'password' } : null; }
  if (op === 'paste') {
    const data = new DataTransfer(); if (arg.text !== undefined) data.setData('text/plain', arg.text);
    for (const f of arg.files) data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    const a = active() ?? document.body;
    const go = a.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
    // 製品が自分で受け取らなければ、ブラウザが普段するように文字を入れる
    if (go && arg.text !== undefined) document.execCommand('insertText', false, arg.text);
    return true;
  }
  if (op === 'clearFocused') {
    const a = active();
    if (!a || !(a.isContentEditable || 'value' in a)) return false;
    if (a.isContentEditable ? a.textContent : a.value) setValue(a, '');
    return true;
  }
  if (op === 'insertText') return document.execCommand('insertText', false, arg);
  if (op === 'tapAt') {
    // 本物のタップと同じ順番で、イベントを発生させる
    const x = arg.x + (window.visualViewport?.offsetLeft ?? 0), y = arg.y + (window.visualViewport?.offsetTop ?? 0);
    let el: any = document.elementFromPoint(x, y);
    while (el?.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
    if (!el) return false;
    const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window };
    const pointer = { ...base, pointerId: 1, pointerType: 'touch', isPrimary: true };
    const fire = (e: Event) => el.dispatchEvent(e);
    const touch = (type: string) => {
      if (typeof Touch !== 'function' || typeof TouchEvent !== 'function') return true;
      const t = [new Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY })]; const down = type === 'touchstart';
      return fire(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: down ? t : [], targetTouches: down ? t : [], changedTouches: t }));
    };
    fire(new PointerEvent('pointerdown', { ...pointer, buttons: 1 })); const a = touch('touchstart');
    fire(new PointerEvent('pointerup', pointer)); const b = touch('touchend');
    if (!a || !b) return true;
    if (fire(new MouseEvent('mousedown', { ...base, buttons: 1 }))) {
      const field = el.closest('input,textarea,select,button,a[href],[tabindex],[contenteditable]');
      if (field) field.focus({ preventScroll: true }); else (document.activeElement as HTMLElement | null)?.blur?.();
    }
    fire(new MouseEvent('mouseup', base)); el.click ? el.click() : fire(new MouseEvent('click', base));
    return true;
  }
  if (op === 'clearData') {
    try { localStorage.clear(); sessionStorage.clear(); } catch { /* 使えないページ */ }
    const jobs: Promise<unknown>[] = [];
    if ((indexedDB as any)?.databases) jobs.push(indexedDB.databases().then((dbs) => Promise.all(dbs.map((d) => new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = r; })))));
    if (window.caches) jobs.push(caches.keys().then((k) => Promise.all(k.map((n) => caches.delete(n)))));
    if (navigator.serviceWorker) jobs.push(navigator.serviceWorker.getRegistrations().then((r) => Promise.all(r.map((x) => x.unregister()))));
    return Promise.allSettled(jobs).then(() => true);
  }

  if (op === 'shows') {
    // 桁区切りや改行、全角・半角、大文字・小文字が変わって表示されても見つける
    // 記号そのものが値の一部のこともあるので、記号を残した形と除いた形を、それぞれ同じ形どうしで比べる
    const base = (x: any) => String(x ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu, '');
    const bare = (x: any) => base(x).replace(/[\p{P}\p{S}]/gu, '');
    const has = (text: string, part: string) => !!part && text.includes(part);
    const secrets = (arg as string[]).map((s) => [base(s), bare(s)]);
    const whole = (x: any) => { const b = base(x), r = bare(x); return secrets.some(([sb, sr]) => has(b, sb) || has(r, sr)); };
    // 入力欄では、入力の途中や書きかけも見えているので、値の一部だけの一致も含める
    const partly = (x: any) => { const b = base(x), r = bare(x); return whole(x) || secrets.some(([sb, sr]) => has(sb, b) || has(sr, r)); };
    const look = (doc: Document): boolean => all(doc).some((e: any) => {
      // 部品の内側に直接書かれた文字は、どの要素の文字としても現れない。部品そのものが大きさを持たないこともあるので、大きさは見ない
      if (e.shadowRoot && whole([...e.shadowRoot.childNodes].map((n: any) => n.nodeType === 3 ? n.data : n.nodeType === 1 ? n.innerText ?? n.textContent : '').join(''))) return true;
      // 内側を外へ見せない部品は、確かめられない
      if (!e.shadowRoot && e.localName.includes('-') && e.ownerDocument.defaultView?.customElements.get(e.localName) && (shown(e) || getComputedStyle(e).display === 'contents')) return true;
      if (!shown(e)) return false;
      if (['IFRAME', 'FRAME', 'OBJECT', 'EMBED'].includes(e.tagName)) {
        let inner: Document | null = null; try { inner = e.contentDocument; } catch { /* 別のオリジン */ }
        return inner ? look(inner) : true; // 中を確かめられないものは、見えているとみなす
      }
      if (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file'].includes(e.type))) return e.type !== 'password' && (partly(e.value) || whole(e.placeholder));
      if (e.isContentEditable && partly(e.innerText)) return true;
      return whole(e.innerText ?? e.textContent) || (e.tagName === 'INPUT' && whole(e.value)) || (e.tagName === 'SELECT' && whole(e.selectedOptions[0]?.label));
    });
    return look(document);
  }
  const vv = window.visualViewport; const ox = vv?.offsetLeft ?? 0; const oy = vv?.offsetTop ?? 0;
  const vw = vv?.width ?? innerWidth; const vh = vv?.height ?? innerHeight;
  const found = query(target);
  if (op === 'reveal') {
    const el = found[0] && boxOf(found[0]); if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    return true;
  }
  if (op === 'setPicker') {
    const a: any = found[0] && fieldOf(found[0]); if (!a || a.tagName !== 'INPUT' || !PICKERS.includes(a.type)) return 'missing'; if (a.matches(':disabled') || a.getAttribute('aria-disabled') === 'true') return 'disabled'; if (a.readOnly) return 'readonly';
    const was = a.value, set = (v: string) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(a), 'value')?.set?.call(a, v); set(arg);
    // 受け付けない書き方は、空や既定の値に直される。製品に知らせる前に、元へ戻す
    if (!(a.type === 'range' ? arg !== '' && Number(a.value) === Number(arg) : a.type === 'color' ? a.value === arg.toLowerCase() : arg === '' || a.value !== '')) { set(was); return 'invalid'; }
    a.focus({ preventScroll: true }); for (const type of ['input', 'change']) a.dispatchEvent(new Event(type, { bubbles: true, composed: type === 'input' })); return 'ok';
  }
  if (op === 'select') {
    const el: any = found[0]; if (!el || el.tagName !== 'SELECT') return 'not-select';
    const option = [...el.options].find((o: any) => norm(o.label || o.text) === norm(arg)) as any;
    if (!option || option.disabled) return 'no-option';
    el.focus(); setValue(el, option.value); el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  }
  return found.map((el: any) => {
    const box = boxOf(el)!; const r = box.getBoundingClientRect();
    const cx = r.x + r.width / 2; const cy = r.y + r.height / 2;
    const inView = r.x >= ox - 1 && r.y >= oy - 1 && r.right <= ox + vw + 1 && r.bottom <= oy + vh + 1;
    let coveredBy: string | undefined;
    const top: any = (box.getRootNode() as Document).elementFromPoint?.(cx, cy);
    if (top && !(top === box || box.contains(top) || top.closest?.('label')?.control === el)) coveredBy = `<${top.tagName.toLowerCase()}> ${norm(top.innerText).slice(0, 30)}`;
    // 上に何かが重なっているだけなら、その位置の部品の一覧に、対象も出てくる。区画などで切り取られていれば、出てこない。押せない指定の部品は、いつも出てこないので調べない
    const offscreen = cx < ox || cy < oy || cx >= ox + vw || cy >= oy + vh
      || (!!coveredBy && getComputedStyle(box).pointerEvents !== 'none' && !(box.getRootNode() as Document).elementsFromPoint(cx, cy).some((e) => box.contains(e)));
    const checkable = ['checkbox', 'radio'].includes(el.type);
    return {
      rect: { x: r.x - ox, y: r.y - oy, width: r.width, height: r.height }, inView, offscreen, coveredBy,
      // ラベルなどを指していても、実際に入力を受ける欄で判断する
      secret: el.type === 'password' || el.closest?.('label')?.control?.type === 'password' || !!(el.closest?.('label') ?? el).querySelector?.('input[type=password]'),
      picker: ((f: any) => f.tagName === 'INPUT' && PICKERS.includes(f.type) ? f.type : undefined)(fieldOf(el)),
      disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' || !!el.closest?.('fieldset:disabled'),
      value: checkable ? String(el.checked) : el.tagName === 'SELECT' ? norm(el.selectedOptions[0]?.label) : 'value' in el && typeof el.value === 'string' ? el.value : el.isContentEditable ? el.innerText : undefined,
    };
  });
}
