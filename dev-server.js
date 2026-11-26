// Local development server — zero dependencies. Run: node dev-server.js
// Serves ./public and the same /api/ai handler that Vercel uses.
const http = require('http');
const fs = require('fs');
const path = require('path');

// Minimal .env loader
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env file — demo mode */ }

const { handle, provider, rateLimited } = require('./lib/ai-core.js');
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

http.createServer((req, res) => {
  if (req.url.startsWith('/api/ai')) {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 5e6) req.destroy(); });
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
      if (body.mode !== 'status' && rateLimited(req.socket.remoteAddress)) {
        res.writeHead(429, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'Too many requests' }));
      }
      const out = await handle(body);
      res.writeHead(out.ok ? 200 : (out.status || 500), { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let file = path.normalize(path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(process.env.PORT || 3000, () => {
  console.log(`Taxly v2 running at http://localhost:${process.env.PORT || 3000}  (AI provider: ${provider()})`);
});
