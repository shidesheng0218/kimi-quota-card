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

test('numeric string fields are coerced, non-numeric treated as zero', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-usage-type-'));
  const wire = path.join(root, 'ws', 'session_T', 'agents', 'main');
  fs.mkdirSync(wire, { recursive: true });
  const rec = (u) => JSON.stringify({ type: 'usage.record', model: 'k3.1-pro', time: Date.now(), usage: u });
  fs.writeFileSync(path.join(wire, 'wire.jsonl'), [
    rec({ inputOther: '1000', output: 500, inputCacheRead: 0, inputCacheCreation: 0 }),
    rec({ inputOther: 'abc', output: 100, inputCacheRead: 0, inputCacheCreation: 0 }),
  ].join('\n'));
  const r = aggregateUsage({ days: 30, sessionsDir: root });
  assert.equal(r.totals.input, 1000);
  assert.equal(r.totals.output, 600);
  assert.equal(typeof r.totals.tokens, 'number');
  assert.ok(Number.isFinite(r.totals.cost));
  fs.rmSync(root, { recursive: true, force: true });
});

test('session title read from state.json with fallback', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-usage-title-'));
  const sess = path.join(root, 'ws', 'session_T');
  const wire = path.join(sess, 'agents', 'main');
  fs.mkdirSync(wire, { recursive: true });
  fs.writeFileSync(path.join(sess, 'state.json'), JSON.stringify({ title: '我的会话' }));
  fs.writeFileSync(path.join(wire, 'wire.jsonl'), JSON.stringify({ type: 'usage.record', model: 'k3.1-pro', time: Date.now(), usage: { inputOther: 100, output: 50, inputCacheRead: 0, inputCacheCreation: 0 } }));
  const r = aggregateUsage({ days: 30, sessionsDir: root });
  assert.equal(r.bySession[0].title, '我的会话');
  fs.rmSync(root, { recursive: true, force: true });
});

test('days window excludes records older than the window (cross-day)', () => {
  const root = makeFixture();
  const r = aggregateUsage({ days: 1, sessionsDir: root });
  assert.equal(r.totals.tokens, 3000);
  fs.rmSync(root, { recursive: true, force: true });
});
