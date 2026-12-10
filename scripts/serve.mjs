#!/usr/bin/env node
// 零依賴靜態伺服器（僅供本機開發/測試）。
//   node scripts/serve.mjs --root app --port 8080
//   node scripts/serve.mjs --root app --port 8081 --base /research-lab/ # 掛在子路徑；子路徑外一律 404
//   node scripts/serve.mjs --root app --port 8080 --private data-private   # 另外以 /__private__/ 唯讀提供本機真實資料（僅限 127.0.0.1）
// 只回應 GET/HEAD；拒絕路徑穿越；只綁定 127.0.0.1（--host 0.0.0.0 才對外）。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };

export function createServer({ root, base = '/', privateDir = null }) {
  const rootDir = resolve(root), privDir = privateDir ? resolve(privateDir) : null;
  if (!base.startsWith('/')) base = '/' + base;
  if (!base.endsWith('/')) base += '/';
  return http.createServer(async (req, res) => {
    const send = (code, body, type = 'text/plain; charset=utf-8', extra = {}) => { res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...extra }); res.end(req.method === 'HEAD' ? undefined : body); };
    if (!['GET', 'HEAD'].includes(req.method)) return send(405, 'Method Not Allowed', 'text/plain', { Allow: 'GET, HEAD' });
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(400, 'Bad Request'); }
    if (pathname.includes('\0')) return send(400, 'Bad Request');
    if (base !== '/' && pathname === base.slice(0, -1)) return send(301, '', 'text/plain', { Location: base });
    if (!pathname.startsWith(base)) return send(404, 'Not Found');
    let rel = pathname.slice(base.length);
    // 本機私有資料（--private）：只讀、只在 __private__/ 之下、拒絕路徑穿越；預設不啟用，也不屬於 app/ 或發佈包
    if (rel.startsWith('__private__/')) {
      if (!privDir) return send(404, 'Not Found');
      const pf = resolve(join(privDir, rel.slice('__private__/'.length)));
      if (!pf.startsWith(privDir + sep)) return send(403, 'Forbidden');
      try { const st = await stat(pf); if (!st.isFile()) return send(404, 'Not Found'); send(200, await readFile(pf), MIME[extname(pf).toLowerCase()] ?? 'application/octet-stream', { 'X-Robots-Tag': 'noindex' }); } catch { send(404, 'Not Found'); }
      return;
    }
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = resolve(join(rootDir, rel));
    if (file !== rootDir && !file.startsWith(rootDir + sep)) return send(403, 'Forbidden');
    try {
      const st = await stat(file);
      if (st.isDirectory()) return send(301, '', 'text/plain', { Location: req.url.split('?')[0] + '/' + (req.url.includes('?') ? '?' + req.url.split('?')[1] : '') });
      send(200, await readFile(file), MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
    } catch { send(404, 'Not Found'); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
  const root = arg('root', 'app'), port = Number(arg('port', '8080')), base = arg('base', '/'), host = arg('host', '127.0.0.1');
  const privateDir = arg('private', null);
  if (privateDir && !['127.0.0.1', 'localhost', '::1'].includes(host)) { console.error('--private 只能搭配本機位址（127.0.0.1／localhost）：真實實驗資料不得對外提供。'); process.exit(2); }
  const server = createServer({ root, base, privateDir });
  server.listen(port, host, () => console.log(`LiftSync Research Lab → http://${host}:${port}${base.startsWith('/') ? base : '/' + base}  (root=${resolve(root)}${privateDir ? `；本機私有資料：${resolve(privateDir)} → ${base}__private__/` : ''})`));
}
