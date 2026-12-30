const api = window.anomalyhunt;
const $ = (id) => document.getElementById(id);
const cmd = (type, more = {}) => api.send({ type, ...more });
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const RESULT = { passed: '○ 済み', failed: '× 失敗', skipped: '－ 対象外', stopped: '途中で終了' };
const when = (at) => new Date(at).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
let state, builtOptions = '', recordDir, draftKey, recordsKey, removingId, askingKey;

/** 記録を閉じて進む命令に添える、書きかけのメモ */
const unsaved = () => state.record ? { memo: $('memo').value } : {};
document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => cmd(b.dataset.cmd, b.closest('#failButtons') ? unsaved() : {})));
document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => cmd('speed', { speed: Number(b.dataset.speed) })));
/** 音楽プレイヤーと同じく、1つのボタンで始める・一時停止・続きから再生を切り替える */
const playing = (s) => s.phase === 'running' || s.phase === 'preparing';
$('play').addEventListener('click', () => !playing(state) ? start(['all']) : cmd(state.mode === 'pause' ? 'resume' : 'pause'));
$('save').addEventListener('click', () => cmd('saveMemo', { memo: $('memo').value }));
$('toIssue').addEventListener('click', () => cmd('draft', { kind: 'issue', memo: $('memo').value }));
$('toAgent').addEventListener('click', () => cmd('draft', { kind: 'agent', memo: $('memo').value }));
document.querySelector('[data-close]').addEventListener('click', () => cmd('closeRecord', { memo: $('memo').value }));
$('removeRecord').addEventListener('click', () => cmd('askRemove', { id: state.record.dir.split('/').pop() }));
$('remove').addEventListener('click', () => { $('remove').disabled = true; }); // 二度押しで、済んだ削除を失敗に見せない
for (const [id, yes] of [['answerYes', true], ['answerNo', false]]) $(id).addEventListener('click', () => { $('answerYes').disabled = $('answerNo').disabled = true; cmd('answer', { id: state.asking.id, yes }); }); // 二度押しで、次の質問に答えない
$('send').addEventListener('click', () => { $('send').disabled = true; cmd('send', { title: $('draftTitle').value, body: $('draftBody').value }); });

function chosen() {
  const o = { services: {} };
  if (state.choices.target.length) o.target = $('opt-target').value; else { o.app = $('opt-app').value; o.view = $('opt-view').value; }
  for (const s of state.choices.services) o.services[s.name] = $(`opt-service-${s.name}`).value;
  return o;
}
const start = (selectors) => cmd('start', { selectors, options: chosen(), ...unsaved() });

function buildOptions(s) {
  const key = JSON.stringify([s.choices, s.options]); if (key === builtOptions) return; builtOptions = key;
  const pick = (id, label, list, value) => el('label', {}, label, Object.assign(el('select', { id }, ...list.map((o) => el('option', { value: o.value, textContent: o.label }))), { value }));
  $('options').replaceChildren(
    ...(s.choices.target.length ? [pick('opt-target', '実行先', s.choices.target, s.options.target)] : [pick('opt-view', '表示', s.choices.view, s.options.view), pick('opt-app', 'アプリ', s.choices.app, s.options.app)]),
    ...s.choices.services.map((x) => pick(`opt-service-${x.name}`, `外部サービス: ${x.name}`, x.modes, s.options.services[x.name])));
}
/**
 * プレイリストのように、押した行から最後まで動かします。押した項目は manual でも動かし、後に続く manual は飛ばします。
 * カテゴリの行では、そのカテゴリの最初から続けます。項目がすべて manual のカテゴリは、名指ししたとみて動かします。続ける項目がなければ、カテゴリを渡して理由を出させます。
 */
function fromHere(catalog, id) {
  // 空のカテゴリから始めても、後ろのカテゴリへ続ける
  const head = catalog.findIndex((c) => c.id === id), all = catalog.flatMap((c) => c.items);
  const items = head >= 0 ? catalog.slice(head).flatMap((c) => c.items) : all.slice(Math.max(0, all.findIndex((i) => i.id === id)));
  const named = head >= 0 ? (catalog[head].items.every((i) => i.manual) ? catalog[head].items : []) : items.slice(0, items[0]?.id === id ? 1 : 0);
  const ids = items.filter((i) => !i.manual || named.includes(i)).map((i) => i.id);
  return ids.length ? ids : [id];
}
function buildCatalog(s) {
  const row = (id, title, cls, result, current, manual) => {
    const b = el('button', { className: `pick ${cls} ${result ?? ''}`, title: `${id} から最後まで実行する` }, el('span', { textContent: id }), el('span', { textContent: title }), el('i', { textContent: RESULT[result] ?? (manual ? '個別に実行' : '') }));
    b.dataset.pick = id; if (current) b.setAttribute('aria-current', 'true'); b.addEventListener('click', () => start(fromHere(state.catalog, id))); return b;
  };
  $('catalog').replaceChildren(...s.catalog.map((c) => el('div', { className: 'cat' }, row(c.id, c.title, 'head'), ...c.items.map((i) => row(i.id, i.title, '', i.result, s.current?.id === i.id, i.manual)))));
}
function buildRecords(list) {
  $('noRecords').hidden = list.length > 0;
  $('recordList').replaceChildren(...list.map((r) => {
    const name = r.broken ? r.id : `${when(r.at)}　${r.itemId}`;
    const open = el('button', { className: 'open', disabled: !!r.broken }, el('small', { textContent: name }), el('span', { textContent: r.broken ?? r.title }));
    open.addEventListener('click', () => cmd('openRecord', { id: r.id }));
    const remove = el('button', { textContent: '削除…' }); remove.setAttribute('aria-label', `${name} の記録を削除`); remove.addEventListener('click', () => cmd('askRemove', { id: r.id }));
    const entry = el('div', { className: 'entry' }, open, remove); entry.dataset.record = r.id; return entry;
  }));
}
let lastCatalog = '';
api.onState((s) => {
  state = s; const c = s.current; const active = playing(s);
  document.body.dataset.phase = s.phase; document.body.dataset.mode = s.mode;
  $('itemId').textContent = c?.id ?? '－'; $('itemTitle').textContent = c?.title ?? s.project;
  $('progress').textContent = c ? `${s.progress.index} / ${s.progress.total} 項目` : '異変探しテスト';
  $('phase').textContent = s.asking ? 'あなたの答えを待っています' : s.phase === 'preparing' ? s.preparing : s.phase === 'failed' ? 'この画面で止めています' : s.phase === 'finished' ? '最後まで終わりました' : s.phase === 'aborted' ? '' : !active ? '「再生」で全件を始めます。下の一覧で選んだ行から始めることもできます' : s.mode === 'pause' ? '一時停止中。「再生」で続きから進みます' : c?.byHand ? 'あなたの操作を待っています' : s.mode === 'step' ? 'このステップの終わりで止まります' : '画面を眺めて、異変を探してください';
  $('operation').textContent = c?.operation ?? ''; $('expect').textContent = c?.expect ?? ''; $('detail').textContent = c?.detail ?? '';
  const done = s.phase === 'finished' ? s.outcome : undefined; $('outcome').hidden = !done;
  if (done) {
    const [title, text, notes] = $('outcome').children; const failed = done.notes.some((n) => n.result === 'failed'); $('outcome').dataset.result = failed || done.none ? 'bad' : 'good';
    title.textContent = done.none ? '1件も動かしていません（すべて対象外）' : `結果: ${done.text}`;
    text.textContent = done.none ? `${done.notes.length ? '下の理由と、' : ''}項番と実行先が合っているかを確かめてください。` : 'これで終わりです。このウィンドウは閉じてかまいません。「再生」か下の一覧から、続けて始めることもできます。';
    notes.replaceChildren(...done.notes.map((n) => el('li', { textContent: `${n.id}（${n.result === 'failed' ? '失敗' : '対象外'}）: ${n.message}` }))); notes.hidden = !done.notes.length;
  }
  $('step-info').hidden = !c?.operation; $('byHand').hidden = !(c?.byHand && active); $('opTitle').textContent = s.phase === 'finished' ? '最後の操作' : c?.byHand ? 'お願いする操作' : 'いまの操作';
  $('problem').hidden = !s.problem || !!s.draft;
  if (s.problem) { const [h, p, u] = $('problem').children; h.textContent = s.problem.title; p.textContent = s.problem.message; u.replaceChildren(...s.problem.hints.filter(Boolean).map((t) => el('li', { textContent: t }))); $('failButtons').hidden = s.phase !== 'failed'; }
  $('asking').hidden = !s.asking;
  const asked = s.asking ? JSON.stringify(s.asking) : undefined;
  // 誤って Enter で認めないように、「いいえ」から始める
  if (asked !== askingKey) { askingKey = asked; if (s.asking) { $('askingTitle').textContent = s.asking.title; $('askingText').textContent = s.asking.message; $('answerYes').textContent = s.asking.yes; $('answerNo').textContent = s.asking.no; $('answerYes').disabled = $('answerNo').disabled = false; $('answerNo').focus(); } }
  $('notice').hidden = !s.notice; $('notice').textContent = s.notice ?? '';
  const pausable = active && s.mode !== 'pause'; // 1ステップ送りの間も、押せば止まる
  $('play').dataset.action = pausable ? 'pause' : 'play'; $('play').querySelector('.icon').textContent = pausable ? '❚❚' : '▶\uFE0E'; $('playLabel').textContent = pausable ? '一時停止' : '再生';
  $('play').title = pausable ? 'いまの操作の後で止める' : active ? '止めたところから続ける' : '全件を始める';
  // 答える前に止めると、作った後も止まったままになる。失敗で止まっている間は、下の「やり直す」「次へ」で進める
  $('play').disabled = !!s.asking || s.phase === 'failed'; $('step').disabled = !active || !!s.asking;
  $('anomaly').disabled = !c || !!s.record || s.phase === 'aborted' || !!s.asking; $('anomaly').hidden = !!s.record; $('openRecords').hidden = !!(s.record || s.records);
  document.querySelectorAll('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === s.speed)));

  $('records').hidden = !s.records || !!(s.record || s.draft || s.removing);
  if (s.records) { const key = JSON.stringify(s.records); if (key !== recordsKey) { recordsKey = key; buildRecords(s.records); } }
  $('removing').hidden = !s.removing;
  if (s.removing) { const r = s.removing; $('removingName').textContent = r.broken ? r.id : `${when(r.at)}　${r.itemId}　${r.title}`; $('removingOthers').hidden = !r.others?.length; $('removingOthers').textContent = `あとから置かれたファイルも消えます: ${r.others?.join('、')}`; }
  // 誤って Enter で消さないように、「やめる」から始める
  if (removingId !== s.removing?.id) { removingId = s.removing?.id; $('remove').disabled = false; if (removingId) $('cancelRemove').focus(); }
  $('record').hidden = !s.record || !!(s.draft || s.removing);
  if (s.record) {
    if (recordDir !== s.record.dir) { recordDir = s.record.dir; $('memo').value = s.record.memo; $('shot').hidden = !s.record.screenshotUrl; if (s.record.screenshotUrl) $('shot').src = s.record.screenshotUrl; if (!s.draft) $('memo').focus(); }
    $('recordInfo').textContent = `${when(s.record.at)}　${s.record.itemId} の ${s.record.stepIndex} 番目: ${s.record.operation}`;
    $('saved').textContent = `${s.record.saved ? '保存しました' : s.record.noScreenshot ? '記録しました' : '画面を記録しました'}${s.record.noScreenshot ? `（${s.record.noScreenshot}、画像は残していません）` : ''}: ${s.record.dir}`;
  } else recordDir = undefined;
  $('draft').hidden = !s.draft;
  if (s.draft) {
    const key = JSON.stringify(s.draft); // 編集中の文字を、状態の更新で消さない
    if (key !== draftKey) {
      draftKey = key; $('destination').textContent = s.draft.destination; $('draftNotes').replaceChildren(...s.draft.notes.map((t) => el('li', { textContent: t })));
      $('titleLabel').hidden = s.draft.kind === 'agent'; $('draftTitle').value = s.draft.title; $('draftBody').value = s.draft.body;
      $('send').textContent = s.draft.kind === 'issue' ? 'この内容で Issue を登録する' : s.draft.destination.startsWith('クリップボード') ? 'この内容をコピーする' : 'この内容でエージェントに送る';
      $('send').disabled = !s.draft.canSend;
    }
  } else draftKey = undefined;
  for (const id of ['now', 'controls', 'choose', 'anomaly']) if (s.draft) $(id).hidden = true; else if (id !== 'anomaly') $(id).hidden = false;
  buildOptions(s);
  const key = JSON.stringify([s.catalog, c?.id]); if (key !== lastCatalog) { lastCatalog = key; buildCatalog(s); }
});
