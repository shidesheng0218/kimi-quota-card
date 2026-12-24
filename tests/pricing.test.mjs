import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost } from '../server/pricing.mjs';

test('input tokens priced at 20 per million', () => {
  assert.equal(estimateCost({ input: 1e6, output: 0, cacheRead: 0, cacheCreation: 0 }, 'k3.1-pro'), 20);
});

test('output tokens priced at 100 per million', () => {
  assert.equal(estimateCost({ input: 0, output: 1e6, cacheRead: 0, cacheCreation: 0 }, 'k3.1-pro'), 100);
});

test('cache read priced at 2 per million', () => {
  assert.equal(estimateCost({ input: 0, output: 0, cacheRead: 1e6, cacheCreation: 0 }, 'k3.1-pro'), 2);
});

test('cache creation priced as input', () => {
  assert.equal(estimateCost({ input: 0, output: 0, cacheRead: 0, cacheCreation: 1e6 }, 'k3.1-pro'), 20);
});

test('unknown model falls back to reference price', () => {
  assert.equal(estimateCost({ input: 1e6, output: 0, cacheRead: 0, cacheCreation: 0 }, 'unknown-model'), 20);
});

test('missing usage fields treated as zero', () => {
  assert.equal(estimateCost({}, 'k3.1-pro'), 0);
});
