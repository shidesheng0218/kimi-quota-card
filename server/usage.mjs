import fs from 'node:fs';
import path from 'node:path';
import { estimateCost } from './pricing.mjs';
import { HOME, DATA_DIR } from './quota-core.mjs';

const DEFAULT_SESSIONS = path.join(HOME, 'sessions');
const ROLLUP_FILE = path.join(DATA_DIR, 'usage-rollup.json');

function dateKey(t) {
  const d = new Date(t);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function walkWires(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkWires(p, out);
    else if (e.name === 'wire.jsonl' && p.includes(`${path.sep}main${path.sep}`)) out.push(p);
  }
}

function sessionIdFromPath(p) {
  const parts = p.split(path.sep);
  return parts[parts.length - 4] || 'unknown';
}

function fingerprint(files) {
  let maxMtime = 0;
  for (const f of files) {
    try {
      const m = fs.statSync(f).mtimeMs;
      if (m > maxMtime) maxMtime = m;
    } catch {
      /* ignore */
    }
  }
  return `${files.length}:${maxMtime}`;
}

export function aggregateUsage({ days = 7, sessionsDir = DEFAULT_SESSIONS } = {}) {
  const files = [];
  walkWires(sessionsDir, files);
  const fp = fingerprint(files);
  const isDefault = sessionsDir === DEFAULT_SESSIONS;

  if (isDefault) {
    try {
      const cached = JSON.parse(fs.readFileSync(ROLLUP_FILE, 'utf8'));
      if (cached.fp === fp && cached.days === days) return cached.result;
    } catch {
      /* no cache */
    }
  }

  const cutoff = Date.now() - days * 86400000;
  const daily = new Map();
  const byModel = new Map();
  const bySession = new Map();
  const totals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, tokens: 0, cost: 0, turns: 0 };

  const bump = (map, key, init, u, cost) => {
    const cur = map.get(key) || init();
    cur.input += u.input;
    cur.output += u.output;
    cur.cacheRead += u.cacheRead;
    cur.cacheCreation += u.cacheCreation;
    cur.tokens += u.tokens;
    cur.cost += cost;
    cur.turns += 1;
    map.set(key, cur);
  };

  for (const f of files) {
    let content = '';
    try {
      content = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const sid = sessionIdFromPath(f);
    for (const line of content.split('\n')) {
      if (!line.includes('"usage.record"')) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.type !== 'usage.record') continue;
      if (typeof ev.time !== 'number' || ev.time < cutoff) continue;
      const raw = ev.usage || {};
      const u = {
        input: raw.inputOther || 0,
        output: raw.output || 0,
        cacheRead: raw.inputCacheRead || 0,
        cacheCreation: raw.inputCacheCreation || 0,
      };
      u.tokens = u.input + u.output + u.cacheRead + u.cacheCreation;
      const model = String(ev.model || 'unknown').replace(/^kimi-code\//, '');
      const cost = estimateCost(u, model);

      totals.input += u.input;
      totals.output += u.output;
      totals.cacheRead += u.cacheRead;
      totals.cacheCreation += u.cacheCreation;
      totals.tokens += u.tokens;
      totals.cost += cost;
      totals.turns += 1;

      bump(daily, dateKey(ev.time), () => ({ date: dateKey(ev.time), input: 0, output: 0, cacheRead: 0, cacheCreation: 0, tokens: 0, cost: 0, turns: 0 }), u, cost);
      bump(byModel, model, () => ({ model, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, tokens: 0, cost: 0, turns: 0 }), u, cost);
      bump(bySession, sid, () => ({ sessionId: sid, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, tokens: 0, cost: 0, turns: 0 }), u, cost);
    }
  }

  const result = {
    days,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
    bySession: [...bySession.values()].sort((a, b) => b.tokens - a.tokens),
    totals,
  };

  if (isDefault) {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(ROLLUP_FILE, JSON.stringify({ fp, days, result }));
    } catch {
      /* non-fatal */
    }
  }
  return result;
}
