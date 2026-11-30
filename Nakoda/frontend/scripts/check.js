// Verifies every relative import in the SPA resolves and every file parses.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
let bad = 0;
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(root).filter((x) => x.endsWith('.js'))) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { bad++; console.error('SYNTAX', f, String(e.stderr).split('\n')[0]); }
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/from '(\.[^']+)'/g)) if (!fs.existsSync(path.resolve(path.dirname(f), m[1]))) { bad++; console.error('MISSING', path.relative(root, f), '->', m[1]); }
}
for (const m of fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/(?:src|href)="(\/[^"]+)"/g)) if (!fs.existsSync(path.join(root, m[1]))) { bad++; console.error('MISSING asset', m[1]); }
console.log(bad ? `${bad} problem(s)` : 'frontend OK'); process.exit(bad ? 1 : 0);
