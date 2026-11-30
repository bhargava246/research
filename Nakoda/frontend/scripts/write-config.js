// Build step for static hosts (Vercel): writes public/config.js from the API_BASE env var.
//   API_BASE=https://api.example.com node scripts/write-config.js [outputPath]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiBase = (process.env.API_BASE || '').trim().replace(/\/$/, '');
if (!/^https:\/\/[^\s/]+$/.test(apiBase)) {
  console.error('API_BASE must be set to the backend origin over HTTPS, e.g. https://api.example.com (no path, no trailing slash)');
  process.exit(1);
}
const out = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'config.js');
fs.writeFileSync(out, `// Generated at build time from API_BASE\nwindow.RATEORDER_CONFIG = ${JSON.stringify({ apiBase })};\n`);
console.log(`wrote ${out} (apiBase=${apiBase})`);
