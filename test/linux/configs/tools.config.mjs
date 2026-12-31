import base from '../../native/anomalyhunt.config.mjs';
export default { ...base, features: undefined, scenarios: '../../native/scenarios-tools', targets: { x: { kind: 'electron', entry: '../../native/electron-tools', isolation: 'home', tileWindows: true } } };
