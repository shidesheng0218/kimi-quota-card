import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { aggregateUsage } from '../server/usage.mjs';

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-usage-'));
  const day1 = Date.now() - 2 * 86400000;
  const day2 = day1 + 86400000;
  const rec = (model, time, u) =>
    JSON.stringify({ type: 'usage.record', model, time, usage: u, usageScope: 'turn' });
  const wireA = path.join(root, 'ws1', 'session_A', 'agents', 'main');
  const wireB = path.join(root, 'ws1', 'session_B', 'agents', 'main');
  fs.mkdirSync(wireA, { recursive: true });
  fs.mkdirSync(wireB, { recursive: true });
  fs.writeFileSync(
    path.join(wireA, 'wire.jsonl'),
    [
      rec('kimi-code/k3.1-pro', day1, { inputOther: 1000, output: 500, inputCacheRead: 2000, inputCacheCreation: 0 }),
      rec('kimi-code/k3.1-pro', day1, { inputOther: 1000, output: 500, inputCacheRead: 0, inputCacheCreation: 0 }),
      '{corrupted line that is not json',
      JSON.stringify({ type: 'other.event', foo: 1 }),
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(wireB, 'wire.jsonl'),
    [rec('kimi-code/kimi-for-coding', day2, { inputOther: 2000, output: 1000, inputCacheRead: 0, inputCacheCreation: 0 })].join('\n'),
  );
  return root;
}

test('aggregates totals across sessions, skipping corrupted and non-usage lines', () => {
  const root = makeFixture();
  const r = aggregateUsage({ days: 30, sessionsDir: root });
  assert.equal(r.totals.tokens, 8000);
  assert.equal(r.totals.turns, 3);
  fs.rmSync(root, { recursive: true, force: true });
});

test('groups by model', () => {
  const root = makeFixture();
  const r = aggregateUsage({ days: 30, sessionsDir: root });
  const pro = r.byModel.find((m) => m.model.includes('k3.1-pro'));
  const coding = r.byModel.find((m) => m.model.includes('kimi-for-coding'));
  assert.equal(pro.tokens, 5000);
  assert.equal(coding.tokens, 3000);
  fs.rmSync(root, { recursive: true, force: true });
});

test('groups by session', () => {
  const root = makeFixture();
  const r = aggregateUsage({ days: 30, sessionsDir: root });
  assert.equal(r.bySession.length, 2);
  const a = r.bySession.find((s) => s.sessionId === 'session_A');
  assert.equal(a.tokens, 5000);
  fs.rmSync(root, { recursive: true, force: true });
});

test('groups by day and daily sum equals total', () => {
  const root = makeFixture();
  const r = aggregateUsage({ days: 30, sessionsDir: root });
  assert.equal(r.daily.length, 2);
  assert.equal(r.daily.reduce((s, d) => s + d.tokens, 0), 8000);
  fs.rmSync(root, { recursive: true, force: true });
});

test('respects days window', () => {
  const root = makeFixture();
  const r = aggregateUsage({ days: 0, sessionsDir: root });
  assert.equal(r.totals.tokens, 0);
  fs.rmSync(root, { recursive: true, force: true });
});
