import { browserStorage, defineConfig } from '@tomk79/anomalyhunt';

// 人の操作を待つ項目だけの、小さな設定。人の代わりに、ページが時間を置いて変わる
const page = '<meta charset=utf-8><p id=o>まだ</p><script>setTimeout(()=>{o.textContent="触った"},12000)</script>';
export default defineConfig({
  name: '人の操作待ち', scenarios: './scenarios', views: ['pc'],
  app: { dev: { command: `node -e "require('http').createServer((q,r)=>{r.setHeader('content-type','text/html');r.end(Buffer.from('${Buffer.from(page).toString('base64')}','base64'))}).listen(4831,'127.0.0.1')"`, url: 'http://127.0.0.1:4831/' } },
  storage: browserStorage({ reason: '何も保存しない' }), timeout: 2000,
  features: [{ feature: '操作待ち', spec: 'test', items: ['1-1', '1-2'] }],
});
