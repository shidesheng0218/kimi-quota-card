import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCachedQuota, DATA_DIR, resolveLanguage, clampNumber } from './quota-core.mjs';

export function evaluateGuard({ windows, mode = 'warn', threshold = 15, lang = 'zh' }) {
  if (mode === 'off' || !Array.isArray(windows) || windows.length === 0) return { action: 'allow' };
  const tightest = windows.reduce((a, w) => (!a || w.remainingRatio < a.remainingRatio ? w : a), null);
  const pct = tightest.remainingRatio * 100;
  const wl = tightest.label ? (tightest.label[lang] || tightest.label.zh) : '';

  if (mode === 'block' && pct <= 0) {
    return {
      action: 'block',
      reason:
        lang === 'en'
          ? `${wl} quota is exhausted. Pausing to avoid interrupted work; resumes after the window resets.`
          : `${wl}额度已耗尽，暂停以避免任务中断；窗口重置后恢复。`,
    };
  }
  if (pct <= threshold) {
    return {
      action: 'warn',
      context:
        lang === 'en'
          ? `[Quota guard] ${wl} quota is low (${Math.round(pct)}% remaining). Wrap up the current task soon, avoid starting large new work, and prefer the standard-speed model over highspeed.`
          : `【额度守卫】${wl}额度偏低（剩 ${Math.round(pct)}%）。请尽快收尾当前任务，避免开启大型新工作，优先用常速模型而非 highspeed。`,
    };
  }
  return { action: 'allow' };
}

async function main() {
  let cfg = { mode: 'warn', threshold: 15, language: 'auto', account: null };
  try {
    cfg = { ...cfg, ...JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'guard-config.json'), 'utf8')) };
  } catch {
    /* defaults */
  }
  let result;
  try {
    const lang = resolveLanguage(cfg.language);
    const quota = await getCachedQuota({ account: cfg.account, maxAgeMs: 60000, fetchOnMiss: false });
    result = evaluateGuard({ windows: quota.windows || [], mode: cfg.mode, threshold: clampNumber(cfg.threshold, 15, 0, 100), lang });
  } catch {
    process.exit(0); // fail-open
  }
  if (result.action === 'block') {
    process.stderr.write(result.reason + '\n');
    process.exit(2);
  }
  if (result.action === 'warn') {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: result.context } }) + '\n');
  }
  process.exit(0);
}

const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) main();
