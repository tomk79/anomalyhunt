import { test } from 'node:test';
import { DEVICE_NAME, IosSimulatorSurface } from '../../dist/surfaces/ios-simulator.js';
import { brokenRun, checkFrame, sampleRuns } from '../surface-checks.mjs';

test('ios: 枠が対象とずれない', () => checkFrame(new IosSimulatorSurface(), ['Device Hub', 'Simulator'], DEVICE_NAME));
sampleRuns('ios', 'dev'); brokenRun('ios');
