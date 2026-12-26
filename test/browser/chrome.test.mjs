import { test } from 'node:test';
import { ChromiumSurface } from '../../dist/surfaces/chromium.js';
import { brokenRun, checkFrame, sampleRuns, unsafeRun } from '../surface-checks.mjs';

const OWNERS = ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Google Chrome for Testing'];
for (const view of ['pc', 'mobile']) test(`${view}: 枠が対象とずれない`, () => checkFrame(new ChromiumSurface(view), OWNERS, 'anomalyhunt-frame-test'));
sampleRuns('pc', 'dev'); sampleRuns('mobile', 'built'); brokenRun('pc'); unsafeRun('pc');
