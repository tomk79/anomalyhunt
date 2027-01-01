import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserStorage, item } from '../../dist/index.js';
import { maskWith } from '../../dist/core/errors.js';
import { runDoctor } from '../../dist/core/doctor.js';
import { assertRunnable, browserFor, checkTargets, destination } from '../../dist/core/targets.js';
import { globToRegExp, plainText, shownUrl, urlMatches, urlWritten } from '../../dist/core/urls.js';
import { chromeArgsProblem, mergeChromeArgs } from '../../dist/surfaces/chrome-args.js';
import { hasScreen, missingLibrary, noScreen } from '../../dist/ui/launch.js';
import { drive, FakeSurface, tempDir } from '../helper.mjs';

const config = (web, more = {}) => ({ name: 'x', storage: browserStorage({ reason: 'x' }), app: { dev: { command: 'x', url: 'http://127.0.0.1:1/' } }, targets: { web: { kind: 'chrome', app: 'dev', ...web }, ...more } });

test('壊れる起動の引数は、始める前に、理由を示して断る', () => {
  for (const [arg, why] of [['--no-sandbox', 'サンドボックス'], ['--disable-setuid-sandbox', 'サンドボックス'], ['--no-zygote', 'サンドボックス'], ['--user-data-dir=/x', 'プロファイル'], ['--remote-debugging-port=9222', '接続'], ['--remote-debugging-pipe', '接続'], ['--window-size=1,1', 'viewport'], ['--kiosk', 'viewport'], ['--ozone-platform=x11', '枠の位置'], ['--class=x', '枠の位置'], ['--renderer-cmd-prefix=x', 'サンドボックス'], ['--gpu-launcher=x', 'サンドボックス'], ['--password-store=basic', 'プロファイル'], ['--auto-open-devtools-for-tabs', 'viewport'], ['--disable-features=A,NetworkServiceSandbox', 'サンドボックス'], ['--headless=new', '--headless'], ['--type=renderer', '起動しなく'], ['--version', '起動しなく']])
    assert.throws(() => checkTargets(config({ chromeArgs: [arg] })), (e) => e.message.includes(arg.split('=')[0]) && e.message.includes(why), arg);
  for (const arg of ['-no-sandbox', '/no-sandbox', '--No-Sandbox', 'no-sandbox', ' --no-sandbox', '--', 'http://a.test/', '--a b', '--a\n--no-sandbox']) assert.match(chromeArgsProblem([arg]) ?? '', /使えません/, JSON.stringify(arg));
  assert.match(chromeArgsProblem('--lang=ja'), /配列/); assert.match(chromeArgsProblem([1]), /配列/); assert.match(chromeArgsProblem(['--disable-features']), /値/); assert.match(chromeArgsProblem(['--host-resolver-rules=MAP a b', '--host-resolver-rules=MAP c d']), /2つあります/);
  assert.equal(chromeArgsProblem(['--host-resolver-rules=MAP a 127.0.0.1, MAP * ~NOTFOUND', '--disable-features=A', '--disable-features=B', '--mute-audio']), undefined); checkTargets(config({ chromeArgs: [] }));
  assert.throws(() => checkTargets(config({}, { ios: { kind: 'safari-ios', app: 'dev', chromeArgs: ['--mute-audio'] } })), /kind が chrome のときだけ/);
});
test('値を並べる引数は、既定のものも含めて1つにつなげる', () => {
  assert.deepEqual(mergeChromeArgs(['--a', '--disable-features=Translate'], ['--b=1,2', '--disable-features=X,Translate', '--enable-features=Y'], ['--disable-features=P,Q', '--enable-features=R', '--blink-settings=z=1']), ['--a', '--b=1,2', '--disable-features=P,Q,Translate,X', '--enable-features=R,Y']);
  assert.deepEqual(mergeChromeArgs(['--a'], [], ['--enable-features=R']), ['--a'], 'こちらが付けないものは、Playwright に任せる');
});
test('failOn は、項目に書いたものだけを入れ替え、書き間違いは始める前に知らせる', () => {
  const c = config({ browser: { failOn: { pageError: true, serverError: ['http://a.test/**'] } } }), d = destination(c, { target: 'web' });
  assert.deepEqual(browserFor(d, { failOn: { serverError: false } }).failOn, { pageError: true, serverError: false }); assert.deepEqual(browserFor(d, { colorScheme: 'dark' }).failOn, { pageError: true, serverError: ['http://a.test/**'] });
  for (const failOn of [true, { pageErrors: true }, { pageError: 'yes' }, { serverError: 'http://a.test/' }, { serverError: [1] }, { serverError: ['http://a.test/{a'] }, { serverError: ['/api/**'] }, { serverError: ['localhost:4000/**'] }, { serverError: ['http://a.test/../x'] }]) {
    assert.throws(() => checkTargets(config({ browser: { failOn } })), /failOn/, JSON.stringify(failOn)); assert.throws(() => assertRunnable([item('1-1', 'x', { browser: { failOn } }, () => {})], destination(config(), { target: 'web' })), /1-1 の browser\.failOn/);
  }
});
test('宛先の書き方は、通信の差し替えと同じ読み方をする', () => {
  const ok = (glob, ...urls) => urls.forEach((u) => assert.match(u, globToRegExp(glob))), no = (glob, ...urls) => urls.forEach((u) => assert.doesNotMatch(u, globToRegExp(glob)));
  ok('http://a.test:4000/**', 'http://a.test:4000/', 'http://a.test:4000/b/c?d=1'); no('http://a.test:4000/**', 'http://a.test:40001/', 'http://aXtest:4000/', 'https://a.test:4000/');
  ok('http://LOCALHOST:80/**', 'http://localhost/a'); ok('http://a.test:4000', 'http://a.test:4000/'); ok('http://a.test/設定 1', 'http://a.test/%E8%A8%AD%E5%AE%9A%201'); ok('http://{a,b}.test/**', 'http://b.test/x'); ok('http://*.a.test/**', 'http://x.a.test/y');
  ok('**/api/*', 'http://a.test/api/x', 'http://a.test/v1/api/x?y'); no('**/api/*', 'http://a.test/api/x/y'); ok('**/*.{png,jpg}', 'http://a.test/x.png', 'http://a.test/b/x.jpg'); no('**/*.{png,jpg}', 'http://a.test/x.gif'); no('http://a.test/x?y', 'http://a.test/xzy'); ok('http://a.test/x?y', 'http://a.test/x?y');
});
test('URL は、パスか全体か正規表現で比べ、見せるときは値を伏せる', () => {
  const now = 'http://a.test:3000/settings?tab=1#top';
  for (const w of ['/settings', '/settings?tab=1', '/settings#top', 'http://a.test:3000/settings', /tab=\d/, /settings/g]) { assert.ok(urlWritten(w)); assert.ok(urlMatches(w, now), String(w)); assert.ok(urlMatches(w, now), '2回目も同じ'); }
  for (const w of ['/setting', '/settings/', '/settings?tab=2', '/settings#x', 'http://a.test/settings', 'https://a.test:3000/settings', /^\/settings/]) assert.ok(!urlMatches(w, now), String(w)); for (const w of ['settings', '', '//a.test/x', undefined, 3]) assert.ok(!urlWritten(w), String(w));
  assert.ok(urlMatches('/設定', 'http://a.test/%E8%A8%AD%E5%AE%9A')); assert.ok(!urlMatches('/a', 'about:blank')); assert.ok(urlMatches('app://x/a', 'app://x/a')); assert.ok(!urlMatches('app://x/a', 'app://y/a')); assert.equal(shownUrl('http://a.test/a;jsessionid=S/b#/cb/access_token=abc'), 'http://a.test/a;jsessionid=（伏せた値）/b#/cb/access_token=（伏せた値）');
  assert.equal(shownUrl('https://u:p@a.test/b?token=x&flag&k=#access_token=y'), 'https://a.test/b?token=（伏せた値）&（伏せた値）&k=（伏せた値）#access_token=（伏せた値）'); assert.equal(shownUrl('http://a.test/#/users?key=1'), 'http://a.test/#/users?key=（伏せた値）'); assert.equal(shownUrl('http://a.test/b'), 'http://a.test/b');
});
test('文の中の URL は、伏せる値がどこに重なっても、クエリーも値の一部も出さない', () => {
  const text = 'bad https://app.test/abc/x?token=T1 and http://u:p@b.test/y#T2 end', all = (s) => maskWith([s]);
  assert.equal(plainText(text, (s) => s), 'bad https://app.test/abc/x and http://b.test/y end');
  // 文の中の、すべての部分を、伏せる値にしてみる
  for (let i = 0; i < text.length; i++) for (let j = i + 1; j <= text.length; j++) { const s = text.slice(i, j), out = plainText(text, all(s)); assert.ok(!/T1|T2|token|u:p|p@/.test(out) && !out.includes(s), `${s} → ${out}`); }
  const url = 'http://a.test/p;k=V1/q?a=V2=V3&b=V4&V5#c=V6'; for (let i = 0; i < url.length; i++) for (let j = i + 1; j <= url.length; j++) { const s = url.slice(i, j), out = shownUrl(url, all(s)); assert.ok(!/V\d/.test(out), `${s} → ${out}`); if (!'（伏せた値）'.includes(s)) assert.ok(!maskWith([s])(out).includes(s), `${s} → ${out}`); }
  assert.equal(shownUrl('http://a.test/abc?x=1', all('abc')), 'http://a.test/（伏せた値）?x=（伏せた値）'); assert.equal(shownUrl('http://a.test/abc?x=1', all('c?x')), 'http://…');
  assert.equal(plainText(text, all('abc')), 'bad https://app.test/（伏せた値）/x and http://b.test/y end'); assert.match(plainText(text, all('T1 and')), /文を出しません/);
});
test('新しいタブ・ダウンロード・URL を使えない実行先では、そうと分かる', async () => {
  const { t, step } = drive(new FakeSurface()); for (const [run, name] of [[() => t.newTab(() => {}), '新しいタブの操作'], [() => t.download(() => {}), 'ダウンロードの確認'], [() => t.seeUrl('/'), 'URL の確認']]) await assert.rejects(step(run), (e) => e.message.includes(`この実行先では、${name}を使えません`));
});
test('画面や OS の部品がないときは、足りないものと、次にすることを示す', async (t) => {
  assert.equal(hasScreen('linux', {}), false); assert.ok(hasScreen('linux', { DISPLAY: ':0' }) && hasScreen('linux', { WAYLAND_DISPLAY: 'wayland-0' }) && hasScreen('darwin', {}) && hasScreen('win32', {})); assert.match(noScreen().hints.join(), /--headless/);
  const e = missingLibrary('/x/electron: error while loading shared libraries: libnspr4.so: cannot open shared object file'); assert.match(e.message, /libnspr4\.so/); assert.match(e.hints.join(), /apt install/); assert.equal(missingLibrary('Segmentation fault'), undefined);
  const run = async (o) => { const out = []; const code = await runDoctor(undefined, { cwd: await tempDir(t), preflight: async () => {}, log: (l) => out.push(l), problem: (_e, p) => out.push(p), canControl: async () => true, ...o }); return { code, out: out.join('\n') }; };
  const none = await run({ panel: async () => {}, screen: false }); assert.match(none.out, /－ 操作パネル: 画面がない/); assert.equal(none.code, 0); assert.match((await run({ panel: async () => {}, screen: true })).out, /○ 操作パネル/);
  const broken = await run({ panel: async () => { throw e; }, screen: true }); assert.match(broken.out, /× 操作パネル/); assert.equal(broken.code, 1);
});
test('伏せる値は、URL の中の形になっていても見つける', () => {
  const hide = maskWith(['ひみつ a@b/c+%', 'pass', '$&']); for (const f of [(x) => x, encodeURIComponent, encodeURI, (x) => encodeURIComponent(x).toLowerCase(), (x) => encodeURIComponent(x).replaceAll('%20', '+'), (x) => new URL(`http://a.test/${x}`).pathname.slice(1)]) assert.equal(hide(`http://a.test/${f('ひみつ a@b/c+%')}!`), 'http://a.test/（伏せた値）!', f('ひみつ a@b/c+%'));
  assert.equal(hide('$& p%61ss 100% あ'), '（伏せた値） （伏せた値） 100% あ'); assert.equal(maskWith([''])('abc'), 'abc'); assert.equal(maskWith(['ab', 'abcd'])('abcd ab'), '（伏せた値） （伏せた値）');
});
