import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const guard = path.join(here, '..', 'server', 'guard-check.mjs');
const mcp = path.join(here, '..', 'server', 'quota-mcp.mjs');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'quota-int-'));
}

function writeCache(dir, account, remainingRatio) {
  fs.writeFileSync(
    path.join(dir, 'quota-cache.json'),
    JSON.stringify({ [account]: { t: Date.now(), result: { ok: true, windows: [{ key: 'limit_month_total', label: { zh: '月度总额', en: 'Monthly total' }, remainingRatio }] } } }),
  );
}

function runGuard(dir, cfg) {
  fs.writeFileSync(path.join(dir, 'guard-config.json'), JSON.stringify(cfg));
  return spawnSync(process.execPath, [guard], {
    env: { ...process.env, KIMI_QUOTA_DATA_DIR: dir },
    input: '{}\n',
    encoding: 'utf8',
  });
}

test('guard main: warn injects additionalContext, exit 0', () => {
  const dir = tmpDir();
  writeCache(dir, 'acct-a', 0.1);
  const r = runGuard(dir, { mode: 'warn', threshold: 15, language: 'zh', account: 'acct-a' });
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('additionalContext'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('guard main: block on exhausted exits 2 with reason', () => {
  const dir = tmpDir();
  writeCache(dir, 'acct-a', 0);
  const r = runGuard(dir, { mode: 'block', threshold: 15, language: 'zh', account: 'acct-a' });
  assert.equal(r.status, 2);
  assert.ok(r.stderr.length > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('guard main: off mode allows with no output', () => {
  const dir = tmpDir();
  writeCache(dir, 'acct-a', 0);
  const r = runGuard(dir, { mode: 'off', threshold: 15, language: 'zh', account: 'acct-a' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('guard main: no cache (fetchOnMiss false) fails open, exit 0', () => {
  const dir = tmpDir();
  const r = runGuard(dir, { mode: 'block', threshold: 15, language: 'zh', account: 'acct-a' });
  assert.equal(r.status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('MCP tools/list and tools/call get_usage_report respond over stdio', () => {
  const dir = tmpDir();
  const input =
    [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_usage_report', arguments: { days: 7 } } }),
    ].join('\n') + '\n';
  const r = spawnSync(process.execPath, [mcp], {
    env: { ...process.env, KIMI_QUOTA_DATA_DIR: dir },
    input,
    encoding: 'utf8',
    timeout: 30000,
  });
  const msgs = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const list = msgs.find((m) => m.id === 2);
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ['get_prediction', 'get_quota', 'get_usage_report']);
  const call = msgs.find((m) => m.id === 3);
  const data = JSON.parse(call.result.content[0].text);
  assert.ok(data.totals && typeof data.totals.tokens === 'number');
  assert.ok(Array.isArray(data.daily));
  fs.rmSync(dir, { recursive: true, force: true });
});
