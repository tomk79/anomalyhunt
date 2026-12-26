// わざと失敗させる見本。追加したメモが保存されない不具合を入れて、アプリを起動します。
import config from './anomalyhunt.config.mjs';
export default { ...config, name: 'サンプル（不具合入り）', app: { dev: { ...config.app.dev, env: { ...config.app.dev.env, SAMPLE_BUG: '1' } } } };
