import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';

const HOME = path.join(os.homedir(), '.kimi-code');
const CRED_DIR = path.join(HOME, 'credentials');
const SESSIONS_DIR = path.join(HOME, 'sessions');
const DATA_DIR = path.join(HOME, 'plugin-data', 'kimi-quota-card', 'global');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const HISTORY_CAP = 300;

const BASES = [
  { base: 'https://api.kimi.com/coding/v1', region: '国内' },
  { base: 'https://api.kimi.ai/coding/v1', region: '国际' },
];

const WINDOW_LABELS = {
  limit_5h: '5 小时',
  limit_7d: '7 天',
  limit_month_total: '月度总额',
  limit_month_code: '月度代码',
  limit_month: '月度',
};

function listAccounts() {
  let files = [];
  try {
    files = fs.readdirSync(CRED_DIR).filter((f) => /^kimi-code.*\.json$/.test(f));
  } catch {
    return [];
  }
  files.sort((a, b) => (a === 'kimi-code.json' ? -1 : b === 'kimi-code.json' ? 1 : a.localeCompare(b)));
  return files.map((f, i) => {
    let token = null;
    try {
      const c = JSON.parse(fs.readFileSync(path.join(CRED_DIR, f), 'utf8'));
      token = c.access_token || c.accessToken || c.token || null;
    } catch {
      /* ignore */
    }
    const label = f === 'kimi-code.json' ? '默认账号' : `账号 ${f.replace(/^kimi-code-env-/, '').replace(/\.json$/, '').slice(0, 8) || i + 1}`;
    return { id: f, label, token };
  });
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
            } catch {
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
  let lastErr;
  for (const { base, region } of BASES) {
    try {
      const data = await httpGetJson(`${base}/usages`, token);
      return { data, region };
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
    let workspaces = [];
    try {
      workspaces = fs.readdirSync(SESSIONS_DIR);
    } catch {
      return null;
    }
    for (const ws of workspaces) {
      const p = path.join(SESSIONS_DIR, ws, `session_${sessionId}`, 'agents', 'main', 'wire.jsonl');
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

function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function recordHistory(account, windows) {
  const hist = readHistory();
  const arr = hist[account] || [];
  const sample = { t: Date.now() };
  for (const w of windows) sample[w.key] = w.usedRatio;
  arr.push(sample);
  hist[account] = arr.slice(-HISTORY_CAP);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(hist));
  } catch {
    /* non-fatal */
  }
  return hist[account];
}

async function getQuota(args) {
  const sessionId = args && args.sessionId ? String(args.sessionId) : null;
  const accounts = listAccounts();
  const session = sumTokens(findWire(sessionId));
  session.sessionId = sessionId;

  const result = {
    ok: true,
    fetchedAt: new Date().toISOString(),
    accounts: accounts.map((a) => ({ id: a.id, label: a.label })),
    account: null,
    region: null,
    windows: [],
    session,
    history: [],
  };

  if (accounts.length === 0) {
    result.ok = false;
    result.error = '未找到登录凭据，请先在 Kimi Code 登录。';
    return result;
  }

  const requested = args && args.account ? String(args.account) : null;
  const chosen = accounts.find((a) => a.id === requested) || accounts[0];
  result.account = chosen.id;
  if (!chosen.token) {
    result.ok = false;
    result.error = '该账号凭据无效，请重新登录。';
    return result;
  }

  try {
    const { data, region } = await fetchUsages(chosen.token);
    result.region = region;
    result.windows = parseWindows(data);
    const acct = result.accounts.find((a) => a.id === chosen.id);
    if (acct) acct.label = `${acct.label}（${region}）`;
    if (result.windows.length === 0) result.error = '接口未返回额度窗口。';
    result.history = recordHistory(chosen.id, result.windows);
  } catch (e) {
    result.ok = false;
    result.error =
      e.statusCode === 401 || e.statusCode === 403
        ? '凭据已过期，请在 Kimi Code 重新登录。'
        : `额度接口请求失败：${e.message}`;
    result.history = readHistory()[chosen.id] || [];
  }
  return result;
}

const TOOLS = [
  {
    name: 'get_quota',
    description:
      '读取账号额度窗口（剩余比例与重置时间）、本会话已用 token 与模型，并记录/返回额度历史用于趋势图。支持多账号：accounts 列出全部凭据，account 指定要查询的账号。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 ID；缺省取最近活跃会话。' },
        account: { type: 'string', description: '账号凭据文件名；缺省取第一个。' },
      },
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
        serverInfo: { name: 'kimi-quota-card', version: '0.2.0' },
      },
    });
  } else if (method === 'notifications/initialized' || method === 'initialized') {
    /* notification */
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
