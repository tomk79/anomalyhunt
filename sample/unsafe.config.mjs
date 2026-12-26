// 中止する見本。アプリがテスト専用の保存先を使わず、普段の保存先（data/）につながってしまう設定です。
import config from './anomalyhunt.config.mjs';
export default { ...config, name: 'サンプル（接続先が違う）', app: { dev: { ...config.app.dev, command: 'env -u DATA_DIR node server.mjs' } } };
