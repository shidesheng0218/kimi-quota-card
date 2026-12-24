import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGuard } from '../server/guard-check.mjs';

const win = (r) => [{ key: 'limit_month_total', label: { zh: '月度总额', en: 'Monthly total' }, remainingRatio: r }];

test('warn mode injects wrap-up context when low', () => {
  const r = evaluateGuard({ windows: win(0.1), mode: 'warn', threshold: 15, lang: 'zh' });
  assert.equal(r.action, 'warn');
  assert.ok(r.context && r.context.length > 0);
});

test('block mode blocks when exhausted', () => {
  const r = evaluateGuard({ windows: win(0), mode: 'block', threshold: 15, lang: 'zh' });
  assert.equal(r.action, 'block');
  assert.ok(r.reason && r.reason.length > 0);
});

test('block mode only warns when low but not exhausted', () => {
  const r = evaluateGuard({ windows: win(0.1), mode: 'block', threshold: 15, lang: 'zh' });
  assert.equal(r.action, 'warn');
});

test('off mode always allows', () => {
  const r = evaluateGuard({ windows: win(0), mode: 'off', threshold: 15, lang: 'zh' });
  assert.equal(r.action, 'allow');
});

test('healthy quota allows', () => {
  const r = evaluateGuard({ windows: win(0.9), mode: 'warn', threshold: 15, lang: 'zh' });
  assert.equal(r.action, 'allow');
});

test('empty windows (quota failure) allows — fail-open', () => {
  const r = evaluateGuard({ windows: [], mode: 'block', threshold: 15, lang: 'zh' });
  assert.equal(r.action, 'allow');
});

test('english context when lang en', () => {
  const r = evaluateGuard({ windows: win(0.1), mode: 'warn', threshold: 15, lang: 'en' });
  assert.equal(r.action, 'warn');
  assert.ok(/quota/i.test(r.context));
});
