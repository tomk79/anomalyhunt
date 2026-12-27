const input = document.querySelector('input');
const show = (notes) => {
  document.querySelector('ul').replaceChildren(...notes.map((text) => { const li = document.createElement('li'); li.textContent = text; const b = document.createElement('button'); b.textContent = '削除'; b.onclick = () => memo.remove(text); li.append(b); return li; }));
  document.getElementById('count').textContent = `${notes.length} 件`;
};
document.querySelector('form').onsubmit = (e) => { e.preventDefault(); if (input.value) memo.add(input.value); input.value = ''; };
document.getElementById('settings').onclick = () => memo.settings();
memo.onNotes(show); memo.onFocus(() => { input.focus(); document.getElementById('count').textContent = '新しいメモを書けます'; }); memo.notes().then(show);
