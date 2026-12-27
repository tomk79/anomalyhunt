import { appStorage, defineConfig } from '@tomk79/anomalyhunt';

export default defineConfig({
  name: 'サンプル「メモ帳」（Electron）',
  scenarios: './scenarios',
  targets: {
    dev: { kind: 'electron', title: '開発版', entry: './app' },
    // 配布と同じ形に固めたら、次のように足して、同じシナリオを動かせます
    // packaged: { kind: 'electron', title: '配布と同じ形', path: 'release/mac-arm64/メモ帳.app', build: 'npm run package' },
  },
  storage: appStorage({ reason: 'userData の notes.json だけに保存する' }),
  features: [
    { feature: 'メモの追加と保存', spec: 'SPEC.md 1', items: ['1-1'] },
    { feature: 'メモの削除と、OS のダイアログでの確認', spec: 'SPEC.md 2', items: ['1-2'] },
    { feature: 'すべて消す（メニュー）', spec: 'SPEC.md 3', items: ['1-3'] },
    { feature: '新しいメモ（ショートカット）', spec: 'SPEC.md 4', items: ['1-3'] },
    { feature: '設定ウィンドウ', spec: 'SPEC.md 5', items: ['1-4'] },
  ],
});
