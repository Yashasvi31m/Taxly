// Vercel serverless function: POST /api/ai
// The API key lives only in the server environment, never in the browser.
const { handle, rateLimited } = require('../lib/ai-core.js');

module.exports = async function (req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'POST only' });
  }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const body = typeof req.body === 'string' ? safeJson(req.body) : (req.body || {});
  if (body.mode !== 'status' && rateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many requests — try again in a few minutes.' });
  }
  const out = await handle(body);
  res.status(out.ok ? 200 : (out.status || 500)).json(out);
};

function safeJson(s) { try { return JSON.parse(s); } catch { return {}; } }
