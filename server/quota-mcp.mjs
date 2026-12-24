import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';

const HOME = path.join(os.homedir(), '.kimi-code');
const CRED_DIR = path.join(HOME, 'credentials');
const SESSIONS_DIR = path.join(HOME, 'sessions');

const WINDOW_LABELS = {
  limit_5h: '5 小时',
  limit_7d: '7 天',
  limit_month_total: '月度总额',
  limit_month_code: '月度代码',
  limit_month: '月度',
};

function readCredential() {
  let files = [];
  try {
    files = fs.readdirSync(CRED_DIR).filter((f) => f.startsWith('kimi-code') && f.endsWith('.json'));
  } catch {
    return null;
  }
  files.sort((a, b) => (a === 'kimi-code.json' ? -1 : b === 'kimi-code.json' ? 1 : a.localeCompare(b)));
  for (const f of files) {
    try {
      const c = JSON.parse(fs.readFileSync(path.join(CRED_DIR, f), 'utf8'));
      const token = c.access_token || c.accessToken || c.token;
      if (token) return { token, file: f, expiresAt: c.expires_at };
    } catch {
      /* skip malformed */
    }
  }
  return null;
}

function httpGetJson(url, token) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'kimi-code', Accept: 'application/json' } },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(new Error('bad json'));
            }
          } else {
            const err = new Error(`HTTP ${res.statusCode}`);
            err.statusCode = res.statusCode;
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
  });
}

async function fetchUsages(token) {
  const bases = ['https://api.kimi.com/coding/v1', 'https://api.kimi.ai/coding/v1'];
  let lastErr;
  for (const base of bases) {
    try {
      return await httpGetJson(`${base}/usages`, token);
    } catch (e) {
      lastErr = e;
      if (e.statusCode && e.statusCode !== 401 && e.statusCode !== 403) break;
    }
  }
  throw lastErr || new Error('usages unreachable');
}

function parseWindows(data) {
  const us = data && data.usages;
  if (!us || typeof us !== 'object') return [];
  const out = [];
  for (const [key, val] of Object.entries(us)) {
    if (!key.startsWith('limit_') || !val || typeof val !== 'object') continue;
    const used = typeof val.used_ratio === 'number' ? val.used_ratio : null;
    if (used === null) continue;
    out.push({
      key,
      label: WINDOW_LABELS[key] || key.replace(/^limit_/, ''),
      usedRatio: used,
      remainingRatio: Math.max(0, Math.min(1, 1 - used)),
      resetTime: val.reset_time || null,
    });
  }
  return out;
}

function findWire(sessionId) {
  if (sessionId) {
    const direct = path.join(SESSIONS_DIR);
    let workspaces = [];
    try {
      workspaces = fs.readdirSync(direct);
    } catch {
      return null;
    }
    for (const ws of workspaces) {
      const p = path.join(direct, ws, `session_${sessionId}`, 'agents', 'main', 'wire.jsonl');
      if (fs.existsSync(p)) return p;
    }
  }
  let best = null;
  let bestMtime = -1;
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'wire.jsonl' && p.includes(`${path.sep}main${path.sep}`)) {
        try {
          const m = fs.statSync(p).mtimeMs;
          if (m > bestMtime) {
            bestMtime = m;
            best = p;
          }
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(SESSIONS_DIR);
  return best;
}

function sumTokens(wirePath) {
  const tot = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  let model = null;
  let turns = 0;
  if (!wirePath) return { ...tot, total: 0, model, turns };
  let content = '';
  try {
    content = fs.readFileSync(wirePath, 'utf8');
  } catch {
    return { ...tot, total: 0, model, turns };
  }
  for (const line of content.split('\n')) {
    if (!line.includes('"usage.record"')) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type !== 'usage.record') continue;
    const u = ev.usage || {};
    tot.input += u.inputOther || 0;
    tot.output += u.output || 0;
    tot.cacheRead += u.inputCacheRead || 0;
    tot.cacheCreation += u.inputCacheCreation || 0;
    model = ev.model || model;
    turns += 1;
  }
  return { ...tot, total: tot.input + tot.output + tot.cacheRead + tot.cacheCreation, model, turns };
}

async function getQuota(args) {
  const sessionId = args && args.sessionId ? String(args.sessionId) : null;
  const session = sumTokens(findWire(sessionId));
  session.sessionId = sessionId;
  const result = { ok: true, fetchedAt: new Date().toISOString(), windows: [], session };
  const cred = readCredential();
  if (!cred) {
    result.ok = false;
    result.error = '未找到登录凭据，请先在 Kimi Code 登录。';
    return result;
  }
  try {
    const data = await fetchUsages(cred.token);
    result.windows = parseWindows(data);
    if (result.windows.length === 0) result.error = '接口未返回额度窗口。';
  } catch (e) {
    result.ok = false;
    result.error =
      e.statusCode === 401 || e.statusCode === 403
        ? '凭据已过期，请在 Kimi Code 重新登录。'
        : `额度接口请求失败：${e.message}`;
  }
  return result;
}

const TOOLS = [
  {
    name: 'get_quota',
    description:
      '读取当前账号的额度窗口（5h/月度等剩余比例与重置时间）以及指定会话的已用 token、模型。只读，不修改任何文件。',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string', description: '会话 ID；缺省取最近活跃的会话。' } },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handle(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'kimi-quota-card', version: '0.1.0' },
      },
    });
  } else if (method === 'notifications/initialized' || method === 'initialized') {
    /* notification, no response */
  } else if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
  } else if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  } else if (method === 'tools/call') {
    const name = params && params.name;
    if (name !== 'get_quota') {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${name}` } });
      return;
    }
    try {
      const data = await getQuota((params && params.arguments) || {});
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
    } catch (e) {
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(e.message || e) }) }], isError: true },
      });
    }
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found ${method}` } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    handle(req).catch((e) => {
      if (req && req.id !== undefined) send({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message: String(e.message || e) } });
    });
  }
});
process.stdin.on('end', () => process.exit(0));
