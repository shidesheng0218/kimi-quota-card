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

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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

function sessionInfoFromPath(p) {
  const parts = p.split(path.sep);
  const sid = parts[parts.length - 4] || 'unknown';
  const sessionDir = parts.slice(0, -3).join(path.sep);
  let title = null;
  try {
    const st = JSON.parse(fs.readFileSync(path.join(sessionDir, 'state.json'), 'utf8'));
    if (st && typeof st.title === 'string' && st.title.trim()) title = st.title.trim();
  } catch {
    /* no metadata */
  }
  return { sid, title: title || sid.replace(/^session_/, '').slice(0, 8) };
}

function emptyAgg() {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, tokens: 0, cost: 0, turns: 0 };
}

function addAgg(target, u, cost) {
  target.input += u.input;
  target.output += u.output;
  target.cacheRead += u.cacheRead;
  target.cacheCreation += u.cacheCreation;
  target.tokens += u.tokens;
  target.cost += cost;
  target.turns += 1;
}

function accumulate(target, agg) {
  target.input += agg.input;
  target.output += agg.output;
  target.cacheRead += agg.cacheRead;
  target.cacheCreation += agg.cacheCreation;
  target.tokens += agg.tokens;
  target.cost += agg.cost;
  target.turns += agg.turns;
}

function parseFile(wirePath) {
  const { sid, title } = sessionInfoFromPath(wirePath);
  const partial = { sid, title, daily: {}, model: {}, session: {} };
  let content = '';
  try {
    content = fs.readFileSync(wirePath, 'utf8');
  } catch {
    return partial;
  }
  for (const line of content.split('\n')) {
    if (!line.includes('"usage.record"')) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type !== 'usage.record' || typeof ev.time !== 'number') continue;
    const raw = ev.usage || {};
    const u = {
      input: num(raw.inputOther),
      output: num(raw.output),
      cacheRead: num(raw.inputCacheRead),
      cacheCreation: num(raw.inputCacheCreation),
    };
    u.tokens = u.input + u.output + u.cacheRead + u.cacheCreation;
    const model = String(ev.model || 'unknown').replace(/^kimi-code\//, '');
    const cost = estimateCost(u, model);
    const date = dateKey(ev.time);

    addAgg((partial.daily[date] ||= emptyAgg()), u, cost);
    const mk = `${date}\u0000${model}`;
    addAgg((partial.model[mk] ||= emptyAgg()), u, cost);
    const sk = `${date}\u0000${sid}`;
    addAgg((partial.session[sk] ||= emptyAgg()), u, cost);
  }
  return partial;
}

function readRollup() {
  try {
    const r = JSON.parse(fs.readFileSync(ROLLUP_FILE, 'utf8'));
    return r && r.files ? r : { files: {} };
  } catch {
    return { files: {} };
  }
}

export function aggregateUsage({ days = 7, sessionsDir = DEFAULT_SESSIONS } = {}) {
  const files = [];
  walkWires(sessionsDir, files);
  const isDefault = sessionsDir === DEFAULT_SESSIONS;
  const rollup = isDefault ? readRollup() : { files: {} };
  const seen = new Set();

  const partials = [];
  for (const f of files) {
    seen.add(f);
    let mtime = 0, size = 0;
    try {
      const st = fs.statSync(f);
      mtime = st.mtimeMs;
      size = st.size;
    } catch {
      continue;
    }
    const cached = rollup.files[f];
    let partial;
    if (cached && cached.mtime === mtime && cached.size === size) {
      partial = cached.partial;
    } else {
      partial = parseFile(f);
      rollup.files[f] = { mtime, size, partial };
    }
    partials.push(partial);
  }
  for (const key of Object.keys(rollup.files)) if (!seen.has(key)) delete rollup.files[key];

  const cutoffDate = dateKey(Date.now() - days * 86400000);
  const daily = new Map();
  const byModel = new Map();
  const bySession = new Map();
  const totals = emptyAgg();
  const titles = {};

  const merge = (map, key, agg, init) => {
    const cur = map.get(key) || init();
    accumulate(cur, agg);
    map.set(key, cur);
  };

  for (const p of partials) {
    titles[p.sid] = p.title;
    for (const [date, agg] of Object.entries(p.daily)) {
      if (date < cutoffDate) continue;
      merge(daily, date, agg, () => ({ date, ...emptyAgg() }));
      accumulate(totals, agg);
    }
    for (const [key, agg] of Object.entries(p.model)) {
      const [date, model] = key.split('\u0000');
      if (date < cutoffDate) continue;
      merge(byModel, model, agg, () => ({ model, ...emptyAgg() }));
    }
    for (const [key, agg] of Object.entries(p.session)) {
      const [date, sid] = key.split('\u0000');
      if (date < cutoffDate) continue;
      merge(bySession, sid, agg, () => ({ sessionId: sid, ...emptyAgg() }));
    }
  }

  const result = {
    days,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
    bySession: [...bySession.values()].map((s) => ({ ...s, title: titles[s.sessionId] || s.sessionId })).sort((a, b) => b.tokens - a.tokens),
    totals,
  };

  if (isDefault) {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(ROLLUP_FILE, JSON.stringify({ files: rollup.files }));
    } catch {
      /* non-fatal */
    }
  }
  return result;
}
