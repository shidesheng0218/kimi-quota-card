import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import { execFile } from 'node:child_process';

export const HOME = path.join(os.homedir(), '.kimi-code');
const CRED_DIR = path.join(HOME, 'credentials');
const SESSIONS_DIR = path.join(HOME, 'sessions');
export const DATA_DIR = process.env.KIMI_QUOTA_DATA_DIR || path.join(HOME, 'plugin-data', 'kimi-quota-card', 'global');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const NOTIFY_STATE_FILE = path.join(DATA_DIR, 'notify-state.json');
const HISTORY_CAP = 300;

export function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const BASES = [
  { base: 'https://api.kimi.com/coding/v1', region: { zh: '国内', en: 'CN' } },
  { base: 'https://api.kimi.ai/coding/v1', region: { zh: '国际', en: 'Global' } },
];

export const WINDOW_LABELS = {
  limit_5h: { zh: '5 小时', en: '5 hours' },
  limit_7d: { zh: '7 天', en: '7 days' },
  limit_month_total: { zh: '月度总额', en: 'Monthly total' },
  limit_month_code: { zh: '月度代码', en: 'Monthly code' },
  limit_month: { zh: '月度', en: 'Monthly' },
};

export function windowLabel(key) {
  return WINDOW_LABELS[key] || { zh: key.replace(/^limit_/, ''), en: key.replace(/^limit_/, '') };
}

export function resolveLanguage(setting, locale) {
  if (setting === 'zh' || setting === 'en') return setting;
  const loc = String(locale || process.env.LANG || process.env.LC_ALL || '').toLowerCase();
  return loc.startsWith('zh') ? 'zh' : 'en';
}

export function listAccounts() {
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
    const suffix = f.replace(/^kimi-code-env-/, '').replace(/\.json$/, '').slice(0, 8);
    const label =
      f === 'kimi-code.json'
        ? { zh: '默认账号', en: 'Default account' }
        : { zh: `账号 ${suffix || i + 1}`, en: `Account ${suffix || i + 1}` };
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

export async function fetchUsages(token) {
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

export function parseWindows(data) {
  const us = data && data.usages;
  if (!us || typeof us !== 'object') return [];
  const out = [];
  for (const [key, val] of Object.entries(us)) {
    if (!key.startsWith('limit_') || !val || typeof val !== 'object') continue;
    const used = typeof val.used_ratio === 'number' ? val.used_ratio : null;
    if (used === null) continue;
    out.push({
      key,
      label: windowLabel(key),
      usedRatio: used,
      remainingRatio: Math.max(0, Math.min(1, 1 - used)),
      resetTime: val.reset_time || null,
    });
  }
  return out;
}

export function findWire(sessionId) {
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

export function sumTokens(wirePath) {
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

export function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  } catch {
    return {};
  }
}

export function recordHistory(account, windows) {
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

export async function getQuota(args) {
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
    result.error = { zh: '未找到登录凭据，请先在 Kimi Code 登录。', en: 'No login credential found. Please sign in to Kimi Code first.' };
    return result;
  }

  const requested = args && args.account ? String(args.account) : null;
  const chosen = accounts.find((a) => a.id === requested) || accounts[0];
  result.account = chosen.id;
  if (!chosen.token) {
    result.ok = false;
    result.error = { zh: '该账号凭据无效，请重新登录。', en: 'Invalid credential for this account. Please sign in again.' };
    return result;
  }

  try {
    const { data, region } = await fetchUsages(chosen.token);
    result.region = region;
    result.windows = parseWindows(data);
    const acct = result.accounts.find((a) => a.id === chosen.id);
    if (acct) acct.label = { zh: `${acct.label.zh}（${region.zh}）`, en: `${acct.label.en} (${region.en})` };
    if (result.windows.length === 0) result.error = { zh: '接口未返回额度窗口。', en: 'The API returned no quota windows.' };
    result.history = recordHistory(chosen.id, result.windows);
  } catch (e) {
    result.ok = false;
    result.error =
      e.statusCode === 401 || e.statusCode === 403
        ? { zh: '凭据已过期，请在 Kimi Code 重新登录。', en: 'Credential expired. Please sign in to Kimi Code again.' }
        : { zh: `额度接口请求失败：${e.message}`, en: `Quota API request failed: ${e.message}` };
    result.history = readHistory()[chosen.id] || [];
  }
  if (result.ok) writeQuotaCache(chosen.id, result);
  return result;
}

function readNotifyState() {
  try {
    return JSON.parse(fs.readFileSync(NOTIFY_STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeNotifyState(state) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(NOTIFY_STATE_FILE, JSON.stringify(state));
  } catch {
    /* non-fatal */
  }
}

export function sendDesktopNotification(title, body) {
  if (process.platform !== 'darwin') return false;
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const script = `display notification "${esc(body)}" with title "${esc(title)}"`;
  execFile('osascript', ['-e', script], () => {});
  return true;
}

export async function checkAndNotify({ threshold = 15, language = 'auto', notifyEnabled = true } = {}) {
  if (!notifyEnabled) return { notified: [] };
  const lang = resolveLanguage(language);
  const accounts = listAccounts();
  const state = readNotifyState();
  const notified = [];

  for (const acct of accounts) {
    if (!acct.token) continue;
    let windows;
    try {
      const { data } = await fetchUsages(acct.token);
      windows = parseWindows(data);
    } catch {
      continue;
    }
    writeQuotaCache(acct.id, { ok: true, account: acct.id, windows, history: readHistory()[acct.id] || [] });
    const acctState = state[acct.id] || {};
    for (const w of windows) {
      const remainingPct = w.remainingRatio * 100;
      const level = remainingPct <= 0 ? 'exhausted' : remainingPct <= threshold ? 'low' : 'ok';
      const prev = (acctState[w.key] && acctState[w.key].level) || 'ok';
      if (level !== 'ok' && level !== prev) {
        const wl = w.label[lang];
        const title = lang === 'zh' ? 'Kimi Code 额度提醒' : 'Kimi Code Quota Alert';
        const body =
          level === 'exhausted'
            ? lang === 'zh'
              ? `${wl}额度已耗尽，任务可能中断。窗口重置后恢复。`
              : `${wl} quota exhausted; tasks may be interrupted. Resumes after the window resets.`
            : lang === 'zh'
              ? `${wl}额度仅剩 ${Math.round(remainingPct)}%，建议收尾或切回常速模型。`
              : `${wl} quota at ${Math.round(remainingPct)}% remaining. Consider wrapping up or switching to the standard model.`;
        sendDesktopNotification(title, body);
        notified.push({ account: acct.id, window: w.key, level });
        acctState[w.key] = { level, t: Date.now() };
      } else if (level === 'ok') {
        acctState[w.key] = { level: 'ok', t: Date.now() };
      }
    }
    state[acct.id] = acctState;
  }
  writeNotifyState(state);
  return { notified };
}

const QUOTA_CACHE_FILE = path.join(DATA_DIR, 'quota-cache.json');

function readCacheMap(cacheFile) {
  try {
    const m = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {};
  }
}

export function writeQuotaCache(account, result, cacheFile = QUOTA_CACHE_FILE) {
  if (!account || !result || !result.ok) return;
  const map = readCacheMap(cacheFile);
  const { session, ...accountLevel } = result;
  map[account] = { t: Date.now(), result: accountLevel };
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(map));
  } catch {
    /* non-fatal */
  }
}

function defaultAccountId() {
  const a = listAccounts();
  return a.length ? a[0].id : null;
}

export async function getCachedQuota({
  maxAgeMs = 60000,
  account = null,
  sessionId = null,
  fetcher = getQuota,
  cacheFile = QUOTA_CACHE_FILE,
  fetchOnMiss = true,
} = {}) {
  const acct = account || defaultAccountId();
  const c = acct ? readCacheMap(cacheFile)[acct] : null;
  if (c && Date.now() - c.t < maxAgeMs) return c.result;
  if (!fetchOnMiss) return { ok: false, windows: [], accounts: [], history: [] };
  const result = await fetcher({ account: acct, sessionId });
  writeQuotaCache(result.account || acct, result, cacheFile);
  return result;
}
