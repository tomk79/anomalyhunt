const api = window.anomalyhunt;
const $ = (id) => document.getElementById(id);
const cmd = (type, more = {}) => api.send({ type, ...more });
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const RESULT = { passed: '○ 済み', failed: '× 失敗', skipped: '－ 対象外', stopped: '途中で終了' };
const when = (at) => new Date(at).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
/** 一時停止と再生のキーの、表示と、読み上げに伝える名前。登録するのは main.ts */
const PLAY_KEY = /Mac/.test(navigator.platform) ? ['⌥Space', 'Alt+Space'] : ['Ctrl+Alt+Space', 'Control+Alt+Space'];
let state, picked, shownStatus, followed, recordDir, draftKey, recordsKey, removingId, askingKey;

/** メモは、打つ手が止まったら自動で保存する。メモを添える命令を送るときは、その命令が保存するので、待っている分を取り消す */
let saving;
const memoNow = () => { clearTimeout(saving); saving = undefined; return { memo: $('memo').value }; };
const saveNow = () => { if (saving !== undefined) cmd('saveMemo', memoNow()); };
$('memo').addEventListener('input', () => { clearTimeout(saving); saving = setTimeout(saveNow, 600); });
addEventListener('beforeunload', saveNow); // 打ってすぐパネルを閉じても、失わない
/** 記録を閉じて進む命令に添える、書きかけのメモ */
const unsaved = () => state.record ? memoNow() : {};
document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => cmd(b.dataset.cmd, b.closest('#failButtons') ? unsaved() : {})));
document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => cmd('speed', { speed: Number(b.dataset.speed) })));
/** 音楽プレイヤーと同じく、1つのボタンで始める・一時停止・続きから再生を切り替える */
const playing = (s) => s.phase === 'running' || s.phase === 'preparing';
$('play').addEventListener('click', () => !playing(state) ? start(['all']) : cmd(state.mode === 'pause' ? 'resume' : 'pause'));
// どのアプリが手前でも届くキー。条件を変えている間など、ボタンを押せないときは何もしない
api.onPlayKey(() => { if (state && playing(state) && !opened.length) $('play').click(); });
$('toIssue').addEventListener('click', () => cmd('draft', { kind: 'issue', ...memoNow() }));
$('toAgent').addEventListener('click', () => cmd('draft', { kind: 'agent', ...memoNow() }));
document.querySelector('[data-close]').addEventListener('click', () => cmd('closeRecord', memoNow()));
$('removeRecord').addEventListener('click', () => { $('recordMenu').hidePopover(); saveNow(); cmd('askRemove', { id: state.record.dir.split(/[\\/]/).pop() }); });
$('recordMenu').addEventListener('keydown', (e) => { if (e.key === 'Tab') $('recordMenu').hidePopover(); }); // 開いたボタンに戻してから、その前後へ移る
$('remove').addEventListener('click', () => { $('remove').disabled = true; }); // 二度押しで、済んだ削除を失敗に見せない
for (const [id, yes] of [['answerYes', true], ['answerNo', false]]) $(id).addEventListener('click', () => { $('answerYes').disabled = $('answerNo').disabled = true; cmd('answer', { id: state.asking.id, yes }); }); // 二度押しで、次の質問に答えない
$('send').addEventListener('click', () => { $('send').disabled = true; cmd('send', { title: $('draftTitle').value, body: $('draftBody').value }); });

const start = (selectors) => cmd('start', { selectors, options: picked, ...unsaved() });

/** 条件の欄。値は o から取ります */
const fields = ({ choices }, o) => [
  ...(choices.target.length ? [{ id: 'opt-target', label: '実行先', list: choices.target, value: o.target }] : [{ id: 'opt-view', label: '表示', list: choices.view, value: o.view }, { id: 'opt-app', label: 'アプリ', list: choices.app, value: o.app }]),
  ...choices.services.map((x) => ({ id: `opt-service-${x.name}`, label: `外部サービス: ${x.name}`, list: x.modes, value: o.services[x.name] })),
];
/** 開いているモーダル。後に開いたものが手前に出る。条件を変えている間に、頼んであった記録が届くなど、重なることがある */
const opened = [];
function toggle(dialog, open) {
  if (dialog.open === open) return;
  if (open) { opened.push(dialog); dialog.showModal(); } else { opened.splice(opened.indexOf(dialog), 1); dialog.close(); }
}
/** パネルには、次に始めるときに使う条件だけを出す。いまの実行と違うときは、そう添える */
function showConditions(s) {
  const now = fields(s, picked);
  $('conditionList').replaceChildren(...now.map((f) => el('li', {}, `${f.label}: `, el('b', { textContent: f.list.find((x) => x.value === f.value)?.label ?? '－' }))));
  $('later').hidden = !(playing(s) || s.phase === 'failed') || fields(s, s.options).every((f, i) => f.value === now[i].value);
}
$('openSettings').addEventListener('click', () => {
  $('options').replaceChildren(...fields(state, picked).map((f) => el('label', {}, f.label, Object.assign(el('select', { id: f.id }, ...f.list.map((o) => el('option', { value: o.value, textContent: o.label }))), { value: f.value }))));
  toggle($('settings'), true);
});
for (const id of ['cancelSettings', 'closeSettings']) $(id).addEventListener('click', () => toggle($('settings'), false));
$('applySettings').addEventListener('click', () => {
  const o = { services: {} };
  if (state.choices.target.length) o.target = $('opt-target').value; else { o.app = $('opt-app').value; o.view = $('opt-view').value; }
  for (const s of state.choices.services) o.services[s.name] = $(`opt-service-${s.name}`).value;
  picked = o; toggle($('settings'), false); showConditions(state);
});
/** 開くか閉じるかは状態で決まるので、ブラウザに勝手に閉じさせず、いちばん手前のモーダルの閉じるボタンを押したことにする。ボタンに印のない画面（下書きと質問）は、誤って失わないように閉じない */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing) return; // 変換の取り消しでは閉じない
  e.preventDefault(); if ($('recordMenu').matches(':popover-open')) return $('recordMenu').hidePopover();
  [...opened.at(-1)?.querySelectorAll('[data-esc]') ?? []].find((b) => b.checkVisibility())?.click();
});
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
function buildCatalog(s, now) {
  const row = (id, title, cls, result, current, manual) => {
    const b = el('button', { className: `pick ${cls} ${result ?? ''}`, title: `${id} から最後まで実行する` }, el('span', { textContent: id }), el('span', { textContent: title }), el('i', { textContent: RESULT[result] ?? (manual ? '個別に実行' : '') }));
    b.dataset.pick = id; if (current) b.setAttribute('aria-current', 'true'); b.addEventListener('click', () => start(fromHere(state.catalog, id))); return b;
  };
  $('catalog').replaceChildren(...s.catalog.map((c) => el('div', { className: 'cat' }, row(c.id, c.title, 'head'), ...c.items.map((i) => row(i.id, i.title, '', i.result, now === i.id, i.manual)))));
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
/** playKey は、一時停止のキーを使えるか。効かない間は undefined、登録できなかったときは false */
api.onState((s, playKey) => {
  state = s; picked ??= s.options; const active = playing(s);
  const c = s.phase === 'finished' ? undefined : s.current; // 終わったら、最後の項目を「いま」として見せない
  document.body.dataset.phase = s.phase; document.body.dataset.mode = s.mode;
  $('itemId').textContent = c?.id ?? '－'; $('itemTitle').textContent = $('itemTitle').title = c?.title ?? s.project;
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
  $('step-info').hidden = !c?.operation; $('byHand').hidden = !(c?.byHand && active); $('opTitle').textContent = c?.byHand ? 'お願いする操作' : 'いまの操作';
  $('problem').hidden = !s.problem; $('failButtons').hidden = !s.problem || s.phase !== 'failed';
  if (s.problem) { const [h, p, u] = $('problem').children; h.textContent = s.problem.title; p.textContent = s.problem.message; u.replaceChildren(...s.problem.hints.filter(Boolean).map((t) => el('li', { textContent: t }))); }
  toggle($('sheet'), !!(s.records || s.record || s.removing || s.draft)); toggle($('asking'), !!s.asking);
  const asked = s.asking ? JSON.stringify(s.asking) : undefined;
  // 誤って Enter で認めないように、「いいえ」から始める
  if (asked !== askingKey) { askingKey = asked; if (s.asking) { $('askingTitle').textContent = s.asking.title; $('askingText').textContent = s.asking.message; $('answerYes').textContent = s.asking.yes; $('answerNo').textContent = s.asking.no; $('answerYes').disabled = $('answerNo').disabled = false; $('answerNo').focus(); } }
  // モーダルを開いている間は、後ろの知らせが見えない
  for (const id of ['notice', 'sheetNotice']) { $(id).hidden = !s.notice; $(id).textContent = s.notice ?? ''; }
  // 前のステップで下まで読んでいても、変わった内容は始めから見せる
  const status = JSON.stringify([c?.id, c?.stepIndex, c?.operation, s.phase, s.problem, s.notice]); if (status !== shownStatus) { shownStatus = status; $('now').scrollTop = 0; }
  const pausable = active && s.mode !== 'pause'; // コマ送りの間も、押せば止まる
  $('play').dataset.action = pausable ? 'pause' : 'play'; $('playLabel').textContent = pausable ? '一時停止' : '再生';
  $('play').title = pausable ? 'いまの操作の後で止める' : active ? '止めたところから続ける' : '全件を始める';
  $('playKey').hidden = playKey === undefined; $('playKey').textContent = playKey === false ? `${PLAY_KEY[0]} 使用不可` : PLAY_KEY[0];
  if (playKey) $('play').setAttribute('aria-keyshortcuts', PLAY_KEY[1]); else $('play').removeAttribute('aria-keyshortcuts');
  if (playKey === false) $('play').title += `（${PLAY_KEY[0]} は、ほかのアプリが使っているなどの理由で、登録できませんでした）`;
  // 答える前に止めると、作った後も止まったままになる。失敗で止まっている間は、「やり直す」「次へ」で進める
  $('play').disabled = !!s.asking || s.phase === 'failed'; $('step').disabled = !active || !!s.asking;
  $('anomaly').disabled = !s.current || /* 最後の画面は残っているので、終わった後も、その項目の異変として残せる */ !!s.record || s.phase === 'aborted' || !!s.asking;
  document.querySelectorAll('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === s.speed)));

  $('records').hidden = !s.records || !!(s.record || s.draft || s.removing);
  if (s.records) { const key = JSON.stringify(s.records); if (key !== recordsKey) { recordsKey = key; buildRecords(s.records); } }
  $('removing').hidden = !s.removing;
  if (s.removing) { const r = s.removing; $('removingName').textContent = r.broken ? r.id : `${when(r.at)}　${r.itemId}　${r.title}`; $('removingOthers').hidden = !r.others?.length; $('removingOthers').textContent = `あとから置かれたファイルも消えます: ${r.others?.join('、')}`; }
  // 誤って Enter で消さないように、「やめる」から始める
  if (removingId !== s.removing?.id) { removingId = s.removing?.id; $('remove').disabled = false; if (removingId) $('cancelRemove').focus(); }
  $('record').hidden = !s.record || !!(s.draft || s.removing);
  if ($('record').hidden && $('recordMenu').matches(':popover-open')) $('recordMenu').hidePopover();
  if (s.record) {
    if (recordDir !== s.record.dir) { recordDir = s.record.dir; $('memo').value = s.record.memo; $('shot').hidden = !s.record.screenshotUrl; if (s.record.screenshotUrl) $('shot').src = s.record.screenshotUrl; if (!s.draft) $('memo').focus(); }
    $('recordInfo').textContent = `${when(s.record.at)}　${s.record.itemId} の ${s.record.stepIndex} 番目: ${s.record.operation}`;
    $('saved').textContent = `${s.record.saved ? '保存しました' : s.record.noScreenshot ? '記録しました' : '画面を記録しました'}${s.record.noScreenshot ? `（${s.record.noScreenshot}、画像は残していません）` : ''}: ${s.record.dir}`;
  } else { recordDir = undefined; clearTimeout(saving); saving = undefined; }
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
  showConditions(s);
  const key = JSON.stringify([s.catalog, c?.id]); if (key !== lastCatalog) { lastCatalog = key; buildCatalog(s, c?.id); }
  // 動いている行を見える位置に出す。行を選ぼうとしている間は、押し間違えないように動かさない
  if (followed !== c?.id) { followed = c?.id; if (!$('catalog').matches(':hover')) document.querySelector('#catalog [aria-current]')?.scrollIntoView({ block: 'nearest' }); }
});
