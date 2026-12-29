import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { askInTerminal } from '../../dist/ui/terminal.js';

const q = { title: '作りますか？', message: '説明', yes: '作る', no: 'やめる' };
/** 入力を送ってから答えを聞きます */
async function answerWith(feed, signal = new AbortController().signal) {
  const input = new PassThrough(), output = new PassThrough(); let shown = ''; output.on('data', (d) => { shown += d; });
  const p = askInTerminal(q, signal, input, output); setImmediate(() => feed(input)); return { answer: await p, shown };
}
test('端末では、y だけを「はい」とし、問いと選び方を見せる', async () => {
  for (const [typed, want] of [['y', true], [' Yes ', true], ['n', false], ['', false], ['はい', false]]) assert.equal((await answerWith((i) => i.write(`${typed}\n`))).answer, want, typed);
  assert.match((await answerWith((i) => i.write('n\n'))).shown, /作りますか？\n説明\n作るなら y、やめるなら n/);
});
test('端末の入力が閉じたら（Ctrl+D）、待ち続けずに「いいえ」とする', async () => {
  assert.equal((await answerWith((i) => i.end())).answer, false);
});
test('止める合図が来たら、答えを待たずに抜ける', async () => {
  const stop = new AbortController(); await assert.rejects(answerWith(() => stop.abort(), stop.signal));
});
