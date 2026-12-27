const api = window.anomalyhunt;
const $ = (id) => document.getElementById(id);
const cmd = (type, more = {}) => api.send({ type, ...more });
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const RESULT = { passed: '○ 済み', failed: '× 失敗', skipped: '－ 対象外', stopped: '途中で終了' };
let state, builtOptions = '', recordDir, draftKey;

document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => cmd(b.dataset.cmd)));
document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => cmd('speed', { speed: Number(b.dataset.speed) })));
$('pause').addEventListener('click', () => cmd(state.mode === 'pause' ? 'resume' : 'pause'));
$('all').addEventListener('click', () => start(['all']));
$('save').addEventListener('click', () => cmd('saveMemo', { memo: $('memo').value }));
$('toIssue').addEventListener('click', () => cmd('draft', { kind: 'issue', memo: $('memo').value }));
$('toAgent').addEventListener('click', () => cmd('draft', { kind: 'agent', memo: $('memo').value }));
document.querySelector('[data-close]').addEventListener('click', () => cmd('closeRecord', { memo: $('memo').value }));
$('send').addEventListener('click', () => { $('send').disabled = true; cmd('send', { title: $('draftTitle').value, body: $('draftBody').value }); });

function chosen() {
  const o = { services: {} };
  if (state.choices.target.length) o.target = $('opt-target').value; else { o.app = $('opt-app').value; o.view = $('opt-view').value; }
  for (const s of state.choices.services) o.services[s.name] = $(`opt-service-${s.name}`).value;
  return o;
}
const start = (selectors) => cmd('start', { selectors, options: chosen() });

function buildOptions(s) {
  const key = JSON.stringify([s.choices, s.options]); if (key === builtOptions) return; builtOptions = key;
  const pick = (id, label, list, value) => el('label', {}, label, Object.assign(el('select', { id }, ...list.map((o) => el('option', { value: o.value, textContent: o.label }))), { value }));
  $('options').replaceChildren(
    ...(s.choices.target.length ? [pick('opt-target', '実行先', s.choices.target, s.options.target)] : [pick('opt-view', '表示', s.choices.view, s.options.view), pick('opt-app', 'アプリ', s.choices.app, s.options.app)]),
    ...s.choices.services.map((x) => pick(`opt-service-${x.name}`, `外部サービス: ${x.name}`, x.modes, s.options.services[x.name])));
}
function buildCatalog(s) {
  const row = (id, title, cls, result, current) => {
    const b = el('button', { className: `pick ${cls} ${result ?? ''}`, title: `${id} だけを実行する` }, el('span', { textContent: id }), el('span', { textContent: title }), el('i', { textContent: RESULT[result] ?? '' }));
    b.dataset.pick = id; if (current) b.setAttribute('aria-current', 'true'); b.addEventListener('click', () => start([id])); return b;
  };
  $('catalog').replaceChildren(...s.catalog.map((c) => el('div', { className: 'cat' }, row(c.id, c.title, 'head'), ...c.items.map((i) => row(i.id, i.title, '', i.result, s.current?.id === i.id)))));
}
let lastCatalog = '';
api.onState((s) => {
  state = s; const c = s.current; const active = s.phase === 'running' || s.phase === 'preparing';
  document.body.dataset.phase = s.phase; document.body.dataset.mode = s.mode;
  $('itemId').textContent = c?.id ?? '－'; $('itemTitle').textContent = c?.title ?? s.project;
  $('progress').textContent = c ? `${s.progress.index} / ${s.progress.total} 項目` : '異変探しテスト';
  $('phase').textContent = s.phase === 'preparing' ? s.preparing : s.phase === 'failed' ? 'この画面で止めています' : s.phase === 'finished' ? '最後まで終わりました' : s.phase === 'aborted' ? '' : !active ? '下の一覧から選んで始めます' : s.mode === 'pause' ? '一時停止中' : s.mode === 'step' ? 'このステップの終わりで止まります' : '画面を眺めて、異変を探してください';
  $('operation').textContent = c?.operation ?? ''; $('expect').textContent = c?.expect ?? ''; $('detail').textContent = c?.detail ?? '';
  $('step-info').hidden = !c?.operation;
  $('problem').hidden = !s.problem || !!s.draft;
  if (s.problem) { const [h, p, u] = $('problem').children; h.textContent = s.problem.title; p.textContent = s.problem.message; u.replaceChildren(...s.problem.hints.filter(Boolean).map((t) => el('li', { textContent: t }))); $('failButtons').hidden = s.phase !== 'failed'; }
  $('notice').hidden = !s.notice; $('notice').textContent = s.notice ?? '';
  $('pause').textContent = s.mode === 'pause' ? '再開' : '一時停止';
  $('pause').disabled = $('step').disabled = !active; $('stop').disabled = !active && s.phase !== 'failed';
  $('anomaly').disabled = !c || !!s.record || s.phase === 'aborted'; $('anomaly').hidden = !!s.record;
  document.querySelectorAll('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === s.speed)));

  $('record').hidden = !s.record || !!s.draft;
  if (s.record) {
    if (recordDir !== s.record.dir) { recordDir = s.record.dir; $('memo').value = s.record.memo; $('shot').hidden = !s.record.screenshotUrl; if (s.record.screenshotUrl) $('shot').src = s.record.screenshotUrl; if (!s.draft) $('memo').focus(); }
    $('recordInfo').textContent = `${s.record.itemId} の ${s.record.stepIndex} 番目: ${s.record.operation}`;
    $('saved').textContent = s.record.saved ? `保存しました: ${s.record.dir}` : s.record.noScreenshot ? `記録しました（${s.record.noScreenshot}、画像は残していません）: ${s.record.dir}` : `画面を記録しました: ${s.record.dir}`;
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
