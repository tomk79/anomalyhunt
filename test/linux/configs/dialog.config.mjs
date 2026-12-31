import base from '../../native/anomalyhunt.config.mjs';
export default { ...base, features: undefined, scenarios: '../../native/scenarios-dialog', targets: { x: { kind: 'electron', entry: '../../native/electron-dialog' } } };
