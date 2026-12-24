import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getCachedQuota, writeQuotaCache, clampNumber } from '../server/quota-core.mjs';

function tmpCache() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quota-cache-')), 'cache.json');
}

test('serves cached result within TTL without refetching', async () => {
  const cacheFile = tmpCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return { ok: true, windows: [], marker: calls };
  };
  const r1 = await getCachedQuota({ maxAgeMs: 60000, fetcher, cacheFile });
  const r2 = await getCachedQuota({ maxAgeMs: 60000, fetcher, cacheFile });
  assert.equal(calls, 1);
  assert.equal(r2.marker, r1.marker);
  fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
});

test('refetches after TTL expires', async () => {
  const cacheFile = tmpCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return { ok: true, windows: [], marker: calls };
  };
  await getCachedQuota({ maxAgeMs: 60000, fetcher, cacheFile });
  await getCachedQuota({ maxAgeMs: 0, fetcher, cacheFile });
  assert.equal(calls, 2);
  fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
});

test('different account bypasses cache', async () => {
  const cacheFile = tmpCache();
  let calls = 0;
  const fetcher = async (args) => {
    calls += 1;
    return { ok: true, windows: [], account: args.account };
  };
  await getCachedQuota({ maxAgeMs: 60000, account: 'a', fetcher, cacheFile });
  await getCachedQuota({ maxAgeMs: 60000, account: 'b', fetcher, cacheFile });
  assert.equal(calls, 2);
  fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
});

test('fetchOnMiss:false returns empty without fetching (guard fast-path)', async () => {
  const cacheFile = tmpCache();
  let calls = 0;
  const fetcher = async () => { calls += 1; return { ok: true, windows: [] }; };
  const r = await getCachedQuota({ maxAgeMs: 60000, fetchOnMiss: false, fetcher, cacheFile });
  assert.equal(calls, 0);
  assert.equal(r.ok, false);
  assert.deepEqual(r.windows, []);
  fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
});

test('cache is keyed per account: matching account hits, mismatch misses', async () => {
  const cacheFile = tmpCache();
  writeQuotaCache('acct-a', { ok: true, windows: [{ key: 'limit_month_total', remainingRatio: 0.1 }] }, cacheFile);
  const hit = await getCachedQuota({ account: 'acct-a', fetchOnMiss: false, cacheFile });
  assert.equal(hit.ok, true);
  assert.equal(hit.windows[0].remainingRatio, 0.1);
  const miss = await getCachedQuota({ account: 'acct-b', fetchOnMiss: false, cacheFile });
  assert.equal(miss.ok, false);
  assert.deepEqual(miss.windows, []);
  fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
});

test('clampNumber keeps 0, falls back on non-numeric, clamps range', () => {
  assert.equal(clampNumber(0, 15, 0, 100), 0);
  assert.equal(clampNumber('abc', 15, 0, 100), 15);
  assert.equal(clampNumber(undefined, 7, 1, 90), 7);
  assert.equal(clampNumber('3', 7, 1, 90), 3);
  assert.equal(clampNumber(200, 7, 1, 90), 90);
});

test('failed results are not cached', async () => {
  const cacheFile = tmpCache();
  writeQuotaCache('acct-a', { ok: false, windows: [] }, cacheFile);
  const r = await getCachedQuota({ account: 'acct-a', fetchOnMiss: false, cacheFile });
  assert.equal(r.ok, false);
  fs.rmSync(path.dirname(cacheFile), { recursive: true, force: true });
});
