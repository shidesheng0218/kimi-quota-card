// 官方公示参考价（元/百万 token，2026-07）：输入 20 / 缓存读取 2 / 输出 100；缓存创建按输入价。
// 不同模型实际价格有差异，此处为估算；未知模型回退参考价。
const REFERENCE = { input: 20, output: 100, cacheRead: 2, cacheCreation: 20 };

const BY_MODEL = {
  'k3.1-pro': REFERENCE,
  'k3.1-pro-highspeed': REFERENCE,
  'k3': REFERENCE,
  'k3-256k': REFERENCE,
  'kimi-for-coding': REFERENCE,
  'kimi-for-coding-highspeed': REFERENCE,
  'k3.2-flash': REFERENCE,
};

function normalize(model) {
  return String(model || '').replace(/^kimi-code\//, '');
}

export function priceFor(model) {
  return BY_MODEL[normalize(model)] || REFERENCE;
}

export function estimateCost(usage, model) {
  const p = priceFor(model);
  const u = usage || {};
  return (
    ((u.input || 0) * p.input +
      (u.output || 0) * p.output +
      (u.cacheRead || 0) * p.cacheRead +
      (u.cacheCreation || 0) * p.cacheCreation) /
    1e6
  );
}
