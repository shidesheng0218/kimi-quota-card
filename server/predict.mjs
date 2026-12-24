const HOUR = 3600000;
const MIN_SPAN_MS = 10 * 60000;
const MIN_SAMPLES = 3;
const WINDOW_MS = 24 * HOUR;
const MIN_SLOPE = 0.001; // 每小时至少消耗 0.1% 才算有意义，否则视为平稳
const MAX_ETA_HOURS = 24 * 30; // 超过 30 天的预测视为不可靠，返回 null

function slopePerHour(samples, key) {
  const t0 = samples[0].t;
  const xs = samples.map((p) => (p.t - t0) / HOUR);
  const ys = samples.map((p) => p[key]);
  const n = xs.length;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sxy += xs[i] * ys[i];
    sxx += xs[i] * xs[i];
  }
  const denom = n * sxx - sx * sx;
  if (denom === 0) return 0;
  return (n * sxy - sx * sy) / denom;
}

export function predictExhaustion(windows, history) {
  const hist = Array.isArray(history) ? history : [];
  const cutoff = Date.now() - WINDOW_MS;
  return (windows || []).map((w) => {
    const samples = hist
      .filter((p) => typeof p.t === 'number' && p.t >= cutoff && typeof p[w.key] === 'number')
      .sort((a, b) => a.t - b.t);
    const span = samples.length >= 2 ? samples[samples.length - 1].t - samples[0].t : 0;
    const confidence = samples.length >= MIN_SAMPLES && span >= MIN_SPAN_MS ? 'high' : 'low';
    const remaining = Number.isFinite(w.remainingRatio) ? w.remainingRatio : null;

    let etaHours = null;
    let resetsBeforeExhaust = false;
    let trend = 'unknown';
    if (confidence === 'high') {
      const slope = slopePerHour(samples, w.key);
      trend = slope < 0 ? 'recovering' : slope < MIN_SLOPE ? 'stable' : 'depleting';
      if (remaining !== null && slope >= MIN_SLOPE) {
        const eta = remaining / slope;
        if (Number.isFinite(eta) && eta <= MAX_ETA_HOURS) {
          etaHours = eta;
          if (w.resetTime) {
            resetsBeforeExhaust = new Date(w.resetTime).getTime() < Date.now() + etaHours * HOUR;
          }
        }
      }
    }
    const resetExpired = w.resetTime ? new Date(w.resetTime).getTime() <= Date.now() : false;
    return { key: w.key, label: w.label, remainingRatio: w.remainingRatio, etaHours, resetsBeforeExhaust, confidence, trend, resetExpired };
  });
}
