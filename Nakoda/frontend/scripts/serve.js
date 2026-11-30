// Dependency-free static file server for the SPA, with an optional dev proxy for /api.
//   BACKEND_URL  proxy target for /api (default http://localhost:3000; set to "" to disable)
//   PORT         default 5173
//   API_BASE     if set, /config.js is generated from it (handy in containers)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const port = Number(process.env.PORT || 5173);
const backend = process.env.BACKEND_URL === undefined ? 'http://localhost:3000' : process.env.BACKEND_URL;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const headers = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${process.env.API_BASE || ''}; frame-ancestors 'none'`,
};

function proxy(req, res) {
  const u = new URL(req.url, backend);
  const p = http.request(u, { method: req.method, headers: { ...req.headers, host: u.host } }, (r) => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res); // streams SSE untouched
  });
  p.on('error', () => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"error":"Backend unreachable"}'); });
  req.pipe(p);
}

http.createServer((req, res) => {
  if (backend && req.url.startsWith('/api')) return proxy(req, res);
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/config.js' && process.env.API_BASE) {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    return res.end(`window.RATEORDER_CONFIG = ${JSON.stringify({ apiBase: process.env.API_BASE })};`);
  }
  let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) file = path.join(root, 'index.html'); // SPA fallback
  res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': file.endsWith('config.js') ? 'no-store' : 'no-cache' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`Frontend on http://localhost:${port}  (proxy /api -> ${backend || 'disabled'})`));
