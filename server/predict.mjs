const HOUR = 3600000;
const MIN_SPAN_MS = 10 * 60000;
const MIN_SAMPLES = 3;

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
  return (windows || []).map((w) => {
    const samples = hist
      .filter((p) => typeof p.t === 'number' && typeof p[w.key] === 'number')
      .sort((a, b) => a.t - b.t);
    const span = samples.length >= 2 ? samples[samples.length - 1].t - samples[0].t : 0;
    const confidence = samples.length >= MIN_SAMPLES && span >= MIN_SPAN_MS ? 'high' : 'low';

    let etaHours = null;
    let resetsBeforeExhaust = false;
    if (confidence === 'high') {
      const slope = slopePerHour(samples, w.key);
      if (slope > 0) {
        etaHours = w.remainingRatio / slope;
        if (w.resetTime) {
          resetsBeforeExhaust = new Date(w.resetTime).getTime() < Date.now() + etaHours * HOUR;
        }
      }
    }
    return { key: w.key, label: w.label, remainingRatio: w.remainingRatio, etaHours, resetsBeforeExhaust, confidence };
  });
}
