const $ = (s) => document.querySelector(s); const text = $('#text'), dialog = $('dialog'); let notes = [], target;
const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const api = async (method, path = '', body) => { const r = await fetch(`/api/notes${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); notes = await r.json(); render(); };
const closeMenu = () => $('.menu')?.remove();
function render() {
  $('#count').textContent = `残り ${notes.filter((n) => !n.done).length} 件`;
  $('#notes').replaceChildren(...notes.map((n) => {
    const box = el('input', { type: 'checkbox', id: n.id, checked: n.done }); box.onchange = () => api('PATCH', `/${n.id}`, { done: box.checked });
    const more = el('button', { type: 'button', textContent: 'メニュー' }); more.setAttribute('aria-label', `「${n.text}」のメニュー`);
    const li = el('li', { className: n.done ? 'done' : '' }, box, el('label', { htmlFor: n.id, textContent: n.text }), more);
    more.onclick = (e) => { e.stopPropagation(); closeMenu(); const del = el('button', { type: 'button', textContent: '削除' }); del.setAttribute('role', 'menuitem'); del.onclick = () => { closeMenu(); target = n; dialog.firstElementChild.textContent = `「${n.text}」を削除しますか？`; dialog.showModal(); }; const m = el('div', { className: 'menu' }, del); m.setAttribute('role', 'menu'); li.append(m); };
    return li;
  }));
}
document.addEventListener('click', closeMenu);
$('form').onsubmit = async (e) => { e.preventDefault(); const value = text.value.trim(); if (!value) return; await api('POST', '', { text: value }); text.value = ''; };
$('#no').onclick = () => dialog.close(); $('#yes').onclick = async () => { dialog.close(); await api('DELETE', `/${target.id}`); };
api('GET');
fetch('/api/quote').then((r) => r.ok ? r.json() : Promise.reject()).then((q) => { $('#quote').textContent = q.text; }).catch(() => { $('#quote').textContent = 'ひとことを取得できませんでした'; });
