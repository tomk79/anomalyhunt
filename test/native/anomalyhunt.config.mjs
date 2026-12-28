import { appStorage, defineConfig } from '@tomk79/anomalyhunt';

// 見た目と文言が同じ3つのアプリを、1つのシナリオで動かします
export default defineConfig({
  name: 'ネイティブアプリのテスト',
  targets: {
    ios: { kind: 'ios-app', path: '../.tmp/native/ios/App.app', build: './build.sh ios' },
    android: { kind: 'android-app', path: '../.tmp/native/android/app.apk', build: './build.sh android' },
    release: { kind: 'android-app', path: '../.tmp/native/android-release/app.apk', build: './build.sh android-release' },
    mac: { kind: 'mac-app', path: '../.tmp/native/macos/Fixture.app', build: './build.sh macos' },
  },
  scenarios: './scenarios',
  storage: appStorage({ reason: '設定の保存場所か localStorage だけに保存する' }),
  features: [{ feature: 'メモ', spec: 'test', items: ['1-1', '1-2'] }, { feature: '部品', spec: 'test', items: ['2-1', '2-2', '2-3', '2-4', '2-5', '2-6', '2-7', '2-8', '2-9', '2-10', '2-11', '2-12', '2-13'] }, { feature: '端末', spec: 'test', items: ['3-1', '3-2', '3-3', '3-4'] }],
});
