import { test } from 'node:test';
import assert from 'node:assert/strict';
import { predictExhaustion } from '../server/predict.mjs';

const HOUR = 3600000;
const label = { zh: '月度总额', en: 'Monthly total' };

function steadyHistory() {
  const base = Date.now() - 4 * HOUR;
  return [0.46, 0.47, 0.48, 0.49, 0.5].map((used, i) => ({ t: base + i * HOUR, limit_month_total: used }));
}

test('steady decline yields correct eta hours', () => {
  const windows = [{ key: 'limit_month_total', label, remainingRatio: 0.5, resetTime: new Date(Date.now() + 100 * HOUR).toISOString() }];
  const [p] = predictExhaustion(windows, steadyHistory());
  assert.equal(p.confidence, 'high');
  assert.ok(Math.abs(p.etaHours - 50) < 1, `eta ${p.etaHours}`);
  assert.equal(p.resetsBeforeExhaust, false);
});

test('reset before exhaustion flags resetsBeforeExhaust', () => {
  const windows = [{ key: 'limit_month_total', label, remainingRatio: 0.5, resetTime: new Date(Date.now() + 10 * HOUR).toISOString() }];
  const [p] = predictExhaustion(windows, steadyHistory());
  assert.equal(p.resetsBeforeExhaust, true);
});

test('flat usage gives null eta', () => {
  const base = Date.now() - 4 * HOUR;
  const hist = [0.5, 0.5, 0.5, 0.5, 0.5].map((used, i) => ({ t: base + i * HOUR, limit_month_total: used }));
  const windows = [{ key: 'limit_month_total', label, remainingRatio: 0.5, resetTime: null }];
  const [p] = predictExhaustion(windows, hist);
  assert.equal(p.etaHours, null);
});

test('recovering usage (negative slope) gives null eta', () => {
  const base = Date.now() - 4 * HOUR;
  const hist = [0.5, 0.49, 0.48, 0.47, 0.46].map((used, i) => ({ t: base + i * HOUR, limit_month_total: used }));
  const windows = [{ key: 'limit_month_total', label, remainingRatio: 0.54, resetTime: null }];
  const [p] = predictExhaustion(windows, hist);
  assert.equal(p.etaHours, null);
});

test('insufficient samples give low confidence and null eta', () => {
  const hist = [{ t: Date.now(), limit_month_total: 0.5 }];
  const windows = [{ key: 'limit_month_total', label, remainingRatio: 0.5, resetTime: null }];
  const [p] = predictExhaustion(windows, hist);
  assert.equal(p.confidence, 'low');
  assert.equal(p.etaHours, null);
});
