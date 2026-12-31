import assert from 'node:assert/strict';
import { access, chmod, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { item } from '../../dist/index.js';
import { FakeSurface, fine, push, session, tempDir, wait } from '../helper.mjs';
/** sh のコマンドや、macOS のフォルダの形を使うテスト */
const POSIX = process.platform === 'win32' && 'Windows では使えないコマンドか、フォルダの形を使うテストです';

test('「異変！」で記録し、確認画面で見た内容だけを送る', { skip: POSIX }, async (t) => {
  const bin = await tempDir(t); const gh = path.join(bin, 'fake-gh');
  await writeFile(gh, `#!/bin/sh\nprintf '%s\\n' "$@" > "${bin}/args"\ncat > "${bin}/body"\necho https://example.invalid/1\n`); await chmod(gh, 0o755);
  let copied; const { s, ui, dir } = await session(t, [fine], { config: { issue: { repo: 'o/r', labels: ['ui-bug'] } }, deps: { gh, copy: async (x) => { copied = x; } }, port: 4894 });
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 2); await s.handle({ type: 'anomaly' });
  assert.equal(ui.last.mode, 'pause'); const { record } = ui.last;
  await s.handle({ type: 'send', title: 'x', body: 'x' }); assert.match(ui.last.notice, /確認画面/); await assert.rejects(readFile(path.join(bin, 'args')));
  await s.handle({ type: 'draft', kind: 'issue', memo: '一覧がちらつく' });
  const saved = JSON.parse(await readFile(path.join(dir, record.dir, 'record.json'), 'utf8'));
  assert.equal(saved.itemId, '1-2'); assert.equal(saved.operation, '入れる'); assert.equal(saved.expect, '入る'); assert.equal(saved.memo, '一覧がちらつく'); assert.equal(await readFile(path.join(dir, saved.screenshot), 'utf8'), 'png');
  const { draft } = ui.last; assert.equal(draft.title, '[1-2] 一覧がちらつく'); assert.ok(draft.notes.some((n) => n.includes('ui-bug')), 'ラベルも確認画面に出す'); assert.ok(!draft.body.includes(dir), '手元の絶対パスを含めない'); await assert.rejects(readFile(path.join(bin, 'args')), '確認画面の時点では送らない');
  await s.handle({ type: 'send', title: '直した件名', body: '直した本文' });
  assert.deepEqual((await readFile(path.join(bin, 'args'), 'utf8')).trim().split('\n'), ['issue', 'create', '--repo', 'o/r', '--title', '直した件名', '--body-file', '-', '--label', 'ui-bug']);
  assert.equal(await readFile(path.join(bin, 'body'), 'utf8'), '直した本文'); assert.match(ui.last.notice, /登録しました/);
  await s.handle({ type: 'draft', kind: 'agent', memo: 'm' }); await s.handle({ type: 'send', title: '', body: '依頼' }); assert.equal(copied, '依頼');
});
test('伏せるべき値を、パネルにも記録にも出さない', async (t) => {
  const surface = new FakeSurface(); surface.elements.欄.secret = true; surface.elements.名前 = { value: '' };
  const it = item('1-1', '入る', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2'); await c.fill('名前', 'hunter3', { secret: true }); await c.seeValue('欄', 'hunter4'); }); });
  const { s, ui } = await session(t, [it], { surface, port: 4893 }); await s.handle({ type: 'start', selectors: ['all'] }); await ui.until((x) => x.phase === 'failed');
  await s.handle({ type: 'anomaly' }); await s.handle({ type: 'draft', kind: 'agent', memo: '' }); assert.ok(!/hunter/.test(JSON.stringify(ui.states))); assert.match(ui.last.current.detail, /伏せて/);
});
test('伏せた値は、後の失敗の理由にも出ない', async (t) => {
  const surface = new FakeSurface(); surface.type = async (c) => { surface.elements.欄.value += `${c}x`; };
  const bad = (id, f) => item(id, 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); await f(c); }); });
  const { s, ui } = await session(t, [bad('1-1', (c) => c.seeValue('欄', 'hunter2')), bad('1-2', (c) => c.see('hunter2')), bad('1-3', (c) => c.check('hunter2 が届く', () => { throw new Error('hunter2'); }))], { surface, port: 4892 });
  for (const id of ['1-1', '1-2', '1-3']) { await s.handle({ type: 'start', selectors: [id] }); await ui.until((x) => x.phase === 'failed' && x.current.id === id); await s.handle({ type: 'anomaly' }); await s.handle({ type: 'draft', kind: 'agent', memo: '' }); }
  assert.ok(!/hunter|hxux/.test(JSON.stringify(ui.states))); assert.match(ui.last.problem.message, /伏せた値/);
});
test('ラベルなど、入力欄と確かめられないものへの入力は伏せる', async (t) => {
  const surface = new FakeSurface(); surface.elements.見出し = {};
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', () => c.fill('見出し', 'hunter2')); })], { surface, port: 4891 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'finished'); assert.ok(!/hunter/.test(JSON.stringify(ui.states)));
});
test('記録を閉じるとメモが残り、画面は閉じたままになる', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4888 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  await s.handle({ type: 'anomaly' }); const { record } = ui.last; void s.handle({ type: 'saveMemo', memo: 'a' }); await s.handle({ type: 'closeRecord', memo: 'b' });
  assert.equal(ui.last.record, undefined); assert.equal(JSON.parse(await readFile(path.join(dir, record.dir, 'record.json'), 'utf8')).memo, 'b');
});
test('エージェントのコマンドには、確認した依頼文だけが渡る', { skip: POSIX }, async (t) => {
  const { s, ui, dir } = await session(t, [fine], { config: { agent: { command: 'cat > got.txt' } }, port: 4886 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  await s.handle({ type: 'anomaly' }); await s.handle({ type: 'draft', kind: 'agent', memo: 'm' }); await assert.rejects(readFile(path.join(dir, 'got.txt')));
  await s.handle({ type: 'send', title: '', body: '直した依頼' }); const got = () => readFile(path.join(dir, 'got.txt'), 'utf8').catch(() => ''); for (let i = 0; i < 50 && !await got(); i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(await got(), '直した依頼');
});
test('後から現れたパスワード欄と、ダイアログの文言からも、値を伏せる', async (t) => {
  const surface = new FakeSurface(); delete surface.elements.欄; setTimeout(() => { surface.elements.欄 = { value: '', secret: true }; }, 900);
  surface.settle = async () => { throw new Error('ダイアログ「hunter2 で登録しました」が開きました'); };
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', () => c.fill('欄', 'hunter2')); })], { surface, config: { timeout: 3000 }, port: 4885 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); assert.ok(!/hunter/.test(JSON.stringify(ui.states))); assert.match(ui.last.problem.message, /伏せた値/);
});
test('普通の欄がパスワード欄に変わっても、文字列の例外でも、値を伏せる', async (t) => {
  const surface = new FakeSurface(); surface.onTap = () => { surface.elements.欄.secret = true; };
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2'); throw 'hunter2 は使えません'; }); })], { surface, port: 4884 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); assert.ok(!/hunter/.test(JSON.stringify(ui.states))); assert.match(ui.last.problem.message, /使えません/);
  await s.handle({ type: 'anomaly' }); assert.deepEqual(ui.last.record.recentOperations, ['「欄」に入力する（値は伏せています）']);
});
test('押すとパスワード欄が普通の欄に変わっても、値を伏せる', async (t) => {
  const surface = new FakeSurface(); surface.elements.欄.secret = true; surface.onTap = () => { surface.elements.欄.secret = false; };
  const { s, ui } = await session(t, [item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2'); await c.seeValue('欄', 'ちがう'); }); })], { surface, port: 4883 });
  await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); assert.ok(!/hunter/.test(JSON.stringify(ui.states)));
});
test('伏せる値が画面に見えているときは、画像を残さない', async (t) => {
  const surface = new FakeSurface(); const it = item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); await c.see('変化'); }); });
  const { s, ui } = await session(t, [it], { surface, port: 4880 });
  for (const visible of ['hunter2', '']) { surface.visible = visible; await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); assert.equal(ui.last.record.screenshot === null, !!visible); if (visible) assert.match(ui.last.record.noScreenshot, /伏せる値/); }
  surface.visible = ''; surface.shows = async () => { throw new Error('確かめられない'); }; await s.handle({ type: 'closeRecord', memo: '' }); await s.handle({ type: 'anomaly' }); assert.equal(ui.last.record.screenshot, null);
});
test('伏せる欄に前の中身が残っているか、中身を読めないときは、画像を残さない。空にできれば残す', async (t) => {
  let stuck; const surface = new FakeSurface({ tap: async () => { if (stuck === '押せない') throw new Error('押せない'); }, clearFocused: async (f) => { if (f.id !== stuck) surface.elements[f.id].value = ''; }, shows: async (xs) => Object.values(surface.elements).some((e) => e.value && xs.some((x) => x.includes(e.value))) });
  const it = item('1-1', 'x', async (c) => { await c.step('消す', '消える', async () => { await c.fill('欄', '', { secret: true }); await c.fill('別', '', { secret: true }); await c.see('変化'); }); }); const { s, ui } = await session(t, [it], { surface, port: 4872 });
  for (const [left, value, kept, more] of [['欄', 'hunter2', true], ['別', 'hunter2', true], ['', 'hunter2', false], ['押せない', 'hunter2', true], ['', undefined, true], ['', undefined, false, { secret: true }], ['', 'hunter2', true, { disabled: true }], ['', 'hunter2', true, { coveredBy: '幕' }]]) {
    stuck = left; surface.elements = { 欄: { id: '欄', value, ...more }, 別: { id: '別', value: 'hunter3' } }; await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' });
    assert.equal(ui.last.record.screenshot === null, kept, `${left} ${value}`); if (kept) assert.match(ui.last.record.noScreenshot, /伏せる値/); await s.handle({ type: 'closeRecord', memo: '' });
  }
  // 枠を出して、押すのを待っている間
  stuck = ''; surface.elements = { 欄: { id: '欄', value: 'hunter2' }, 別: { id: '別', value: '' } }; let framed; surface.toScreen = async (r) => { framed = true; return r; }; await s.handle({ type: 'start', selectors: ['1-1'] }); while (!framed) await wait(10);
  await s.handle({ type: 'anomaly' }); assert.equal(surface.elements.欄.value, 'hunter2', 'まだ消していない'); assert.equal(ui.last.record.screenshot, null);
});
test('次の項目の準備中でも、前の画面に残る伏せた値を、画像に残さない', async (t) => {
  const surface = new FakeSurface(); surface.elements.変化 = {}; let resets = 0, release; const clear = surface.clearOwnData.bind(surface);
  surface.clearOwnData = async () => { if (++resets === 2) await new Promise((r) => { release = r; }); surface.visible = ''; await clear(); };
  const login = item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); surface.visible = 'hunter2'; }); });
  const { s, ui } = await session(t, [login, fine], { surface, port: 4875 }); await s.handle({ type: 'start', selectors: ['all'] }); while (!release) await wait(20);
  assert.equal(ui.last.current.id, '1-2'); await s.handle({ type: 'anomaly' }); assert.equal(ui.last.record.screenshot, null); assert.match(ui.last.record.noScreenshot, /伏せる値/);
  await s.handle({ type: 'closeRecord', memo: '' }); release(); await s.handle({ type: 'resume' }); await ui.until((x) => x.phase === 'running' && x.current.id === '1-2'); await s.handle({ type: 'anomaly' }); assert.ok(ui.last.record.screenshot, '前の画面が消えた後は、撮れる');
});
test('await を付け忘れた操作の例外からも、値を伏せる', async (t) => {
  let caught; const it = item('1-1', 'x', async (c) => { await c.step('入れる', '入る', async () => { await c.fill('欄', 'hunter2', { secret: true }); const lost = c.check('値は hunter2', () => false); await lost.catch((e) => { caught = e; }); }); });
  const { s, ui } = await session(t, [it], { port: 4864 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'finished');
  assert.ok(caught); assert.ok(!/hunter/.test(caught.message), caught.message); assert.match(caught.message, /伏せた値/);
});
/** 記録を1つ残し、その名前を返します */
async function leave(s, ui, memo) {
  await s.handle({ type: 'anomaly' }); const id = path.basename(ui.last.record.dir); await s.handle({ type: 'closeRecord', memo }); return id;
}
test('残した記録を新しい順に並べ、開き直してメモを直し、下書きを作れる', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4865 });
  await s.handle({ type: 'openRecords' }); assert.deepEqual(ui.last.records, []); await s.handle({ type: 'closeRecords' }); assert.equal(ui.last.records, undefined);
  await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const a = await leave(s, ui, '古い\n2行目'); await wait(5); const b = await leave(s, ui, '');
  await s.handle({ type: 'resume' }); await s.handle({ type: 'openRecords' }); assert.equal(ui.last.mode, 'pause', '読んでいる間は進めない');
  assert.deepEqual(ui.last.records.map((r) => [r.id, r.itemId, r.title]), [[b, '1-2', '（メモなし）見る'], [a, '1-2', '古い']]);
  await s.handle({ type: 'openRecord', id: a }); assert.equal(ui.last.record.memo, '古い\n2行目'); assert.ok(ui.last.record.screenshotUrl.endsWith(`${a}/screenshot.png`));
  await s.handle({ type: 'draft', kind: 'agent', memo: '直した' }); assert.match(ui.last.draft.body, /直した/); assert.ok(ui.last.draft.body.includes(a));
  await s.handle({ type: 'cancelDraft' }); await s.handle({ type: 'closeRecord', memo: 'もう一度' }); assert.equal(ui.last.record, undefined); assert.deepEqual(ui.last.records.map((r) => r.title), ['（メモなし）見る', 'もう一度'], '一覧に戻り、直したメモが出る');
  const saved = JSON.parse(await readFile(path.join(dir, '.anomalyhunt', 'records', a, 'record.json'), 'utf8')); assert.equal(saved.memo, 'もう一度'); assert.ok(!('saved' in saved) && !('screenshotUrl' in saved));
  await s.handle({ type: 'start', selectors: ['1-2'] }); assert.equal(ui.last.records, undefined, '始めたら一覧を閉じる');
});
test('メモを変えずに閉じたら、人が直した report.md を書き換えない', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4869 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'm'); const report = path.join(dir, '.anomalyhunt', 'records', id, 'report.md'); await writeFile(report, '手で直した');
  await s.handle({ type: 'openRecord', id }); await s.handle({ type: 'closeRecord', memo: 'm' }); assert.equal(await readFile(report, 'utf8'), '手で直した');
});
test('記録は、確認を出した1件だけを削除する', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4868 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const a = await leave(s, ui, 'a'); await wait(5); const b = await leave(s, ui, 'b'); const root = path.join(dir, '.anomalyhunt', 'records'); const left = async () => (await readdir(root)).sort();
  await s.handle({ type: 'openRecords' }); await s.handle({ type: 'remove' }); assert.match(ui.last.notice, /選んで/);
  await s.handle({ type: 'askRemove', id: a }); assert.equal(ui.last.removing.title, 'a'); assert.deepEqual(await left(), [a, b], '確認の時点では消さない');
  await s.handle({ type: 'cancelRemove' }); await s.handle({ type: 'remove' }); assert.deepEqual(await left(), [a, b]);
  await s.handle({ type: 'askRemove', id: a }); await s.handle({ type: 'remove' }); assert.deepEqual(await left(), [b]); assert.deepEqual(ui.last.records.map((r) => r.id), [b]);
  await s.handle({ type: 'openRecord', id: b }); await s.handle({ type: 'askRemove', id: b }); await s.handle({ type: 'remove' }); assert.equal(ui.last.record, undefined, '開いている記録を消したら閉じる'); assert.deepEqual(await left(), []);
});
test('記録の外にあるものと、この道具が作っていないフォルダは、開きも消しもしない', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4867 }); await s.handle({ type: 'openRecords' }); const root = path.join(dir, '.anomalyhunt', 'records');
  const outside = path.join(dir, 'outside'), link = '20260101-000000-000-1-1'; for (const d of [outside, path.join(root, 'mine')]) { await mkdir(d); await writeFile(path.join(d, 'keep'), ''); } await symlink(outside, path.join(root, link));
  await s.handle({ type: 'openRecords' }); assert.deepEqual(ui.last.records, []);
  for (const id of [link, 'mine', '..', '../storage', '', `${link}/../mine`]) for (const type of ['openRecord', 'askRemove']) { await s.handle({ type, id }); assert.match(ui.last.notice, /記録がありません/, id); await s.handle({ type: 'remove' }); assert.equal(ui.last.record, undefined); }
  for (const d of [outside, path.join(root, 'mine')]) await access(path.join(d, 'keep'));
});
test('壊れた記録も並べ、開かずに削除できる。保存先は、中身に書かれた場所を使わない', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4866 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'm'); const root = path.join(dir, '.anomalyhunt', 'records'), file = path.join(root, id, 'record.json'); const good = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...good, dir: 'elsewhere', screenshot: '/etc/hosts' })); await rm(path.join(root, id, 'screenshot.png'));
  await s.handle({ type: 'openRecord', id }); assert.equal(ui.last.record.screenshotUrl, null); assert.match(ui.last.record.noScreenshot, /ファイルがない/); await s.handle({ type: 'closeRecord', memo: 'n' }); await assert.rejects(access(path.join(dir, 'elsewhere'))); assert.equal(JSON.parse(await readFile(file, 'utf8')).memo, 'n');
  for (const text of ['{', 'null', '[]', JSON.stringify({ ...good, recentOperations: [1] }), JSON.stringify({ ...good, at: 'いつか' }), JSON.stringify({ ...good, itemId: '1-2; rm' }), JSON.stringify({ ...good, target: 'a b' }), JSON.stringify({ ...good, services: { a: 1 } })]) { await writeFile(file, text); await s.handle({ type: 'openRecords' }); assert.match(ui.last.records[0].broken, /読めません/, text); await s.handle({ type: 'openRecord', id }); assert.equal(ui.last.record, undefined); }
  await s.handle({ type: 'askRemove', id }); await s.handle({ type: 'remove' }); assert.deepEqual(await readdir(root), []);
});
test('あとから置かれたファイルも消えることを、削除の確認で知らせる', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4863 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'm'); await writeFile(path.join(dir, '.anomalyhunt', 'records', id, '調査.md'), 'x'); await s.handle({ type: 'askRemove', id }); assert.deepEqual(ui.last.removing.others, ['調査.md']);
});
test('外で消された記録は、削除を押すと閉じ、一覧からも外れる', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4862 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const root = path.join(dir, '.anomalyhunt', 'records'); const a = await leave(s, ui, 'a'); await wait(5); const b = await leave(s, ui, 'b'); await s.handle({ type: 'openRecords' });
  await s.handle({ type: 'openRecord', id: a }); await rm(path.join(root, a), { recursive: true }); await s.handle({ type: 'askRemove', id: a });
  assert.equal(ui.last.record, undefined); assert.match(ui.last.notice, /記録がありません/); assert.deepEqual(ui.last.records.map((r) => r.id), [b]);
  await s.handle({ type: 'askRemove', id: b }); await rm(path.join(root, b), { recursive: true }); await s.handle({ type: 'remove' }); assert.match(ui.last.notice, /記録がありません/); assert.deepEqual(ui.last.records, []);
});
test('記録の中のファイルがリンクなら、リンク先を読みも書きもしない', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4861 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'm'); const folder = path.join(dir, '.anomalyhunt', 'records', id), outside = path.join(dir, 'outside');
  await writeFile(outside, 'keep'); await rm(path.join(folder, 'report.md')); await symlink(outside, path.join(folder, 'report.md'));
  await s.handle({ type: 'openRecord', id }); await s.handle({ type: 'saveMemo', memo: 'n' }); assert.match(ui.last.notice, /通常のファイルではない/); assert.equal(await readFile(outside, 'utf8'), 'keep'); assert.equal(JSON.parse(await readFile(path.join(folder, 'record.json'), 'utf8')).memo, 'm');
  await s.handle({ type: 'closeRecord', memo: 'm' }); await writeFile(outside, await readFile(path.join(folder, 'record.json'))); await rm(path.join(folder, 'record.json')); await symlink(outside, path.join(folder, 'record.json')); await s.handle({ type: 'openRecords' }); assert.match(ui.last.records[0].broken, /通常のファイルではない/);
});
test('同じ秒の中で名前の並びが前後しても、押した日時の順に並べる', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4860 }); const root = path.join(dir, '.anomalyhunt', 'records'); await mkdir(root, { recursive: true });
  const put = async (id, at) => { await mkdir(path.join(root, id)); await writeFile(path.join(root, id, 'record.json'), JSON.stringify({ itemId: '1-1', itemTitle: 'x', stepIndex: 1, operation: 'o', expect: 'e', recentOperations: [], view: 'v', app: 'dev', services: {}, at, memo: '' })); };
  await put('20260101-000005-900-1-1', new Date(2026, 0, 1, 0, 0, 5, 100).toISOString()); await put('20260101-000005-020-1-1', new Date(2026, 0, 1, 0, 0, 5, 800).toISOString());
  await s.handle({ type: 'openRecords' }); assert.deepEqual(ui.last.records.map((r) => r.id), ['20260101-000005-020-1-1', '20260101-000005-900-1-1']);
});
test('記録を開いたまま、やり直す・次へ・始めるを押しても、書きかけのメモが残る', async (t) => {
  const { s, ui, dir } = await session(t, [push, fine], { port: 4858 }); const memo = async (r) => JSON.parse(await readFile(path.join(dir, r.dir, 'record.json'), 'utf8')).memo;
  const press = async (c) => { await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); const { record } = ui.last; await s.handle({ ...c, memo: `${c.type} の前` }); await ui.until((x) => !x.record); assert.equal(await memo(record), `${c.type} の前`); };
  await s.handle({ type: 'start', selectors: ['1-1'] }); await press({ type: 'retry' }); await press({ type: 'start', selectors: ['1-1'] }); await press({ type: 'next' }); await ui.until((x) => x.phase === 'finished');
});
test('メモを保存できなければ、進まずに記録を開いたままにする', async (t) => {
  const { s, ui, dir } = await session(t, [push], { port: 4857 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); const { record } = ui.last; await rm(path.join(dir, record.dir), { recursive: true });
  for (const c of [{ type: 'retry' }, { type: 'next' }, { type: 'start', selectors: ['1-1'] }]) { await s.handle({ ...c, memo: '大事なメモ' }); await wait(20); assert.equal(ui.last.phase, 'failed', c.type); assert.equal(ui.last.record?.dir, record.dir); assert.match(ui.last.notice, /メモを保存できません/); }
});
test('保存の途中で「次の項目へ」を押しても、記録の状態が壊れない', async (t) => {
  const { s, ui, dir } = await session(t, [push], { port: 4856 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); const { record } = ui.last;
  await Promise.all([s.handle({ type: 'saveMemo', memo: 'a' }), s.handle({ type: 'next', memo: 'ab' })]); await ui.until((x) => x.phase === 'finished'); assert.equal(ui.last.record, undefined); assert.ok(ui.states.every((x) => !x.record || x.record.itemId)); assert.equal(JSON.parse(await readFile(path.join(dir, record.dir, 'record.json'), 'utf8')).memo, 'ab');
});
test('保存が途中で失敗した後、メモを元に戻して閉じても、ファイルの中身とそろう', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4855 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'A'); const folder = path.join(dir, '.anomalyhunt', 'records', id), report = path.join(folder, 'report.md'); await chmod(report, 0o444);
  await s.handle({ type: 'openRecord', id }); await s.handle({ type: 'saveMemo', memo: 'B' }); assert.match(ui.last.notice, /メモを保存できません/); await chmod(report, 0o644); await s.handle({ type: 'saveMemo', memo: 'A' }); assert.equal(ui.last.notice, undefined, '自動の保存が直ったら、知らせを消す');
  s.state.notice = '別のお知らせ'; await s.handle({ type: 'saveMemo', memo: 'A' }); assert.equal(ui.last.notice, '別のお知らせ', '自動の保存では、ほかのお知らせを消さない'); await chmod(report, 0o444);
  await s.handle({ type: 'closeRecord', memo: 'B' }); assert.match(ui.last.notice, /メモを保存できません/); await s.handle({ type: 'closeRecord', memo: 'A' }); assert.ok(ui.last.record, 'そろえられない間は閉じない');
  await chmod(report, 0o644); await s.handle({ type: 'closeRecord', memo: 'A' }); assert.equal(ui.last.record, undefined); assert.equal(JSON.parse(await readFile(path.join(folder, 'record.json'), 'utf8')).memo, 'A'); assert.match(await readFile(report, 'utf8'), /\] A\n/);
});
test('始めた直後に一覧を開いても一時停止し、再開できる', async (t) => {
  const { s, ui } = await session(t, [fine], { port: 4854 }); void s.handle({ type: 'start', selectors: ['1-2'] }); await s.handle({ type: 'openRecords' });
  assert.equal(ui.last.mode, 'pause'); assert.equal(ui.last.phase, 'preparing', '再開のボタンを押せる状態'); assert.deepEqual(ui.last.records, []); await wait(1500); assert.equal(ui.last.mode, 'pause'); assert.ok(!ui.states.some((x) => x.current?.stepIndex));
  await s.handle({ type: 'resume' }); await ui.until((x) => x.phase === 'finished');
});
test('開いた後にフォルダがリンクへ差し替えられたら、リンク先へ書かない', async (t) => {
  const { s, ui, dir } = await session(t, [fine], { port: 4853 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'm'); const folder = path.join(dir, '.anomalyhunt', 'records', id), outside = path.join(dir, 'outside'); await mkdir(outside); for (const f of ['record.json', 'report.md']) await writeFile(path.join(outside, f), 'keep');
  await s.handle({ type: 'openRecord', id }); await rename(folder, path.join(dir, 'moved')); await symlink(outside, folder); await s.handle({ type: 'closeRecord', memo: 'n' }); assert.match(ui.last.notice, /メモを保存できません/);
  for (const f of ['record.json', 'report.md']) assert.equal(await readFile(path.join(outside, f), 'utf8'), 'keep');
});
test('エージェントの出力を、リンク先へ書かない', { skip: POSIX }, async (t) => {
  const { s, ui, dir } = await session(t, [fine], { config: { agent: { command: 'echo out; echo ran > ran.txt' } }, port: 4852 }); await s.handle({ type: 'start', selectors: ['1-2'] }); await ui.until((x) => x.current?.stepIndex === 1);
  const id = await leave(s, ui, 'm'); const log = path.join(dir, '.anomalyhunt', 'records', id, 'agent.log'), outside = path.join(dir, 'outside'); await writeFile(outside, 'keep'); await symlink(outside, log);
  const send = async () => { await s.handle({ type: 'draft', kind: 'agent', memo: 'm' }); await s.handle({ type: 'send', title: '', body: 'x' }); await wait(500); };
  await s.handle({ type: 'openRecord', id }); await send(); assert.match(ui.last.notice, /通常のファイルではない/); assert.equal(await readFile(outside, 'utf8'), 'keep'); await assert.rejects(access(path.join(dir, 'ran.txt')));
  await rm(log); await send(); assert.equal(await readFile(log, 'utf8'), 'out\n');
});
test('やり直す・次へ進む直後に一覧を開いても、一時停止し、再開できる', async (t) => {
  const surface = new FakeSurface(); const { s, ui } = await session(t, [push, fine], { surface, port: 4851 }); surface.alive = async () => { await wait(300); return true; };
  await s.handle({ type: 'start', selectors: ['all'] });
  for (const type of ['retry', 'next']) {
    await ui.until((x) => x.phase === 'failed'); const from = ui.states.length; void s.handle({ type }); await s.handle({ type: 'openRecords' });
    assert.equal(ui.last.mode, 'pause', type); assert.equal(ui.last.phase, 'preparing'); assert.deepEqual(ui.last.records, []); await wait(1000); assert.equal(ui.last.mode, 'pause'); assert.deepEqual(ui.last.records, [], '開いた一覧が、進む処理で閉じない');
    assert.ok(!ui.states.slice(from).some((x) => x.phase === 'running')); await s.handle({ type: 'resume' });
  }
  await ui.until((x) => x.phase === 'finished');
});
test('やり直す・次へ・始める直後に「異変！」を押しても、記録を読む間は止まっている', async (t) => {
  const surface = new FakeSurface(); const { s, ui } = await session(t, [push, fine], { surface, port: 4850 }); surface.alive = async () => { await wait(300); return true; };
  await s.handle({ type: 'start', selectors: ['all'] });
  for (const c of [{ type: 'retry' }, { type: 'next' }, { type: 'start', selectors: ['1-2'] }]) {
    await ui.until((x) => c.type === 'start' ? x.phase === 'running' : x.phase === 'failed'); void s.handle(c); await s.handle({ type: 'anomaly' }); const from = ui.states.length;
    await wait(1000); assert.equal(ui.last.mode, 'pause', c.type); assert.equal(ui.last.phase, 'preparing', '再開のボタンを押せる状態'); assert.ok(!ui.states.slice(from).some((x) => x.phase === 'running'));
    if (c.type !== 'start') { assert.ok(ui.last.record); await s.handle({ type: 'closeRecord', memo: '' }); } await s.handle({ type: 'resume' });
  }
  await ui.until((x) => x.phase === 'finished');
});
test('始めるのを待つ間に押した、一時停止と1ステップ送りが効く。前の一時停止は引き継がない', async (t) => {
  const slow = item('1-1', 'x', { prepare: () => wait(700) }, async (c) => { await c.step('見る', '見える', () => c.see('押す')); });
  const { s, ui } = await session(t, [slow, fine], { port: 4849 }); const begin = async () => { await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.preparing.includes('初期状態')); await wait(100); return s.handle.bind(s, { type: 'start', selectors: ['1-2'] }); };
  let next = (await begin())(); await wait(50); await s.handle({ type: 'pause' }); await next; await wait(500); assert.equal(ui.last.mode, 'pause'); assert.equal(ui.last.phase, 'preparing'); assert.equal(ui.last.current, undefined, '次の項目へ進まない');
  next = (await begin())(); await wait(50); await s.handle({ type: 'step' }); await next; await ui.until((x) => x.mode === 'pause'); assert.equal(ui.last.current.id, '1-2'); assert.equal(ui.last.current.stepIndex, 1);
  await s.handle({ type: 'start', selectors: ['1-2'] }); assert.equal(ui.last.mode, 'run'); await ui.until((x) => x.phase === 'finished');
});
test('書き込みの途中で終わっても、それを待ってから、後に届いたメモを保存する', async (t) => {
  const { s, ui, dir } = await session(t, [push], { port: 4857 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); const file = path.join(dir, ui.last.record.dir, 'record.json');
  void s.handle({ type: 'saveMemo', memo: 'あ'.repeat(20_000_000) }); while (!s.writing) await wait(1); let written = false; void s.writing.then(() => { written = true; }); // 書き終わるまでに間がある長さ
  void s.handle({ type: 'saveMemo', memo: '最後の一文字まで' }); assert.equal(written, false); await s.handle({ type: 'quit' }); assert.ok(written); assert.equal(JSON.parse(await readFile(file, 'utf8')).memo, '最後の一文字まで');
});
test('別の処理が終わらない間に終わっても、それを待たずに、届いたメモを保存する', async (t) => {
  let started = false; const { s, ui, dir } = await session(t, [push], { deps: { copy: () => { started = true; return new Promise(() => {}); } }, port: 4859 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' }); const file = path.join(dir, ui.last.record.dir, 'record.json');
  await s.handle({ type: 'draft', kind: 'agent', memo: '' }); void s.handle({ type: 'send', title: '', body: 'x' }); while (!started) await wait(1);
  void s.handle({ type: 'saveMemo', memo: '順番待ちのメモ' }); await wait(20); assert.equal(JSON.parse(await readFile(file, 'utf8')).memo, ''); await s.handle({ type: 'quit' }); assert.equal(JSON.parse(await readFile(file, 'utf8')).memo, '順番待ちのメモ');
});
test('終わるときにメモを保存できなければ、理由と中身を端末に出す', async (t) => {
  const { s, ui, dir } = await session(t, [push], { port: 4858 }); await s.handle({ type: 'start', selectors: ['1-1'] }); await ui.until((x) => x.phase === 'failed'); await s.handle({ type: 'anomaly' });
  const report = path.join(dir, ui.last.record.dir, 'report.md'); await chmod(report, 0o444); const said = []; t.mock.method(console, 'error', (x) => said.push(x));
  void s.handle({ type: 'saveMemo', memo: '残したい' }); await s.handle({ type: 'quit' }); assert.match(said.join('\n'), /メモを保存できません[^]*書いたメモ: 残したい/);
});
