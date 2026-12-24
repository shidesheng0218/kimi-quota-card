import fs from 'node:fs';
import path from 'node:path';
import { checkAndNotify, DATA_DIR } from './quota-core.mjs';

let cfg = { threshold: 15, language: 'auto', notifyEnabled: true };
try {
  const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'notify-config.json'), 'utf8'));
  cfg = { ...cfg, ...raw };
} catch {
  /* use defaults */
}

try {
  await checkAndNotify({
    threshold: Number(cfg.threshold) || 15,
    language: cfg.language || 'auto',
    notifyEnabled: cfg.notifyEnabled !== false,
  });
} catch {
  /* fail-open: never block the session */
}
process.exit(0);
