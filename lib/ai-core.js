/*
 * Taxly v2 — AI layer.
 *
 * Works with Anthropic Claude or Google Gemini (set one API key as an
 * environment variable). With no key it runs in "demo mode" using simple
 * rule-based fallbacks, so the app never breaks during a presentation.
 *
 * Principle: the LLM handles language (explaining, extracting, planning);
 * the deterministic tax engine handles every rupee. Before any prompt, the
 * server recomputes the user's tax from their profile so the model only ever
 * sees verified numbers.
 */
'use strict';
const T = require('../public/tax-engine.js');

const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
const MAX_FILE_BYTES = 3 * 1024 * 1024;

function provider() {
  const forced = (process.env.AI_PROVIDER || '').toLowerCase();
  if (forced === 'claude' && process.env.ANTHROPIC_API_KEY) return 'claude';
  if (forced === 'gemini' && process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY) return 'claude';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  return 'demo';
}

// ---------------------------------------------------------------- LLM calls
async function callClaude({ system, messages, file, maxTokens }) {
  const msgs = messages.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
  if (file) {
    const last = msgs[msgs.length - 1];
    const block = file.mimeType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.data } }
      : { type: 'image', source: { type: 'base64', media_type: file.mimeType, data: file.data } };
    last.content = [block, { type: 'text', text: last.content }];
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: maxTokens, system, messages: msgs })
  });
  const data = await r.json();
  if (!r.ok) throw new Error((data.error && data.error.message) || `Claude API error ${r.status}`);
  return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
}

// If the main model is overloaded, rate-limited or unavailable, fall back to
// other Gemini models (each has its own capacity and free-tier quota).
const GEMINI_FALLBACKS = [...new Set([GEMINI_MODEL, 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'])].slice(0, 4);
const RETRYABLE = new Set([404, 429, 500, 502, 503, 504]);

async function callGemini({ system, messages, file, maxTokens, json }) {
  const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  if (file) contents[contents.length - 1].parts.unshift({ inline_data: { mime_type: file.mimeType, data: file.data } });
  const generationConfig = { maxOutputTokens: maxTokens };
  if (json) generationConfig.responseMimeType = 'application/json';
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig });
  let lastErr;
  for (const model of GEMINI_FALLBACKS) {
    let r, data;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body, signal: AbortSignal.timeout(12000)
      });
      data = await r.json();
    } catch (e) { lastErr = new Error(`Gemini (${model}) did not respond`); continue; }
    if (r.ok) {
      const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
      const text = parts.map(p => p.text || '').join('');
      if (text) return text;
      lastErr = new Error('Gemini returned an empty answer');
      continue;
    }
    lastErr = new Error((data.error && data.error.message) || `Gemini API error ${r.status}`);
    console.warn('[taxly-ai] gemini', model, r.status, lastErr.message);
    if (!RETRYABLE.has(r.status)) throw lastErr; // e.g. invalid API key: no point retrying
  }
  throw new Error('The AI is busy right now (Google Gemini is under high demand). Please try again in a minute. Details: ' + lastErr.message);
}

async function llm(opts) {
  const p = provider();
  const o = Object.assign({ maxTokens: 1024 }, opts);
  return p === 'claude' ? callClaude(o) : callGemini(o);
}

function parseJson(text) {
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  if (s < 0 || e < s) throw new Error('AI did not return JSON');
  return JSON.parse(text.slice(s, e + 1));
}

// ---------------------------------------------------------------- context
function context(profile) {
  const a = T.analyse(profile);
  const p = a.profile;
  const fmtR = (r) => ({ taxPayable: r.tax, taxableIncome: r.normalIncome,
    deductions: r.deductions, capitalGainsTax: r.capitalGainsTax });
  return {
    analysis: a,
    json: JSON.stringify({
      financialYear: a.fy,
      profile: {
        grossSalary: p.salary, age: { gen: 'below 60', sen: '60-80', sup: '80+' }[p.age],
        city: p.city, basicSalaryPctOfGross: p.basicPct, monthlyRent: p.rentMonthly,
        investments80C: p.sec80C, npsSelf80CCD1B: p.npsSelf, employerNps80CCD2: p.employerNps,
        healthInsuranceSelf: p.healthSelf, healthInsuranceParents: p.healthParents,
        homeLoanInterest: p.homeLoanInterest, freelanceIncome: p.freelance,
        rentalIncomeReceived: p.rentalIncome, otherIncome: p.otherIncome,
        equitySTCG: p.stcgEquity, equityLTCG: p.ltcgEquity
      },
      newRegime: fmtR(a.newRegime),
      oldRegime: fmtR(a.oldRegime),
      recommendedRegime: a.recommended,
      taxPayable: a.tax,
      savedByChoosingRecommendedRegime: a.regimeSavings,
      furtherSavingsPossible: a.furtherSavings,
      taxScore: a.score,
      effectiveTaxRatePct: a.effectiveRate,
      monthlyTds: a.monthlyTds,
      opportunities: a.opportunities.map(o => ({ title: o.title, rupeeImpact: o.impact, detail: o.detail }))
    })
  };
}

const BASE_RULES = `You are Taxly, a friendly tax-planning assistant for salaried Indians, mostly first-time taxpayers aged 22-32.
Facts: Financial year ${T.FY}. The Income-tax Act, 2025 replaced the 1961 Act from 1 April 2026; slabs did not change in Budget 2026, and people still widely use the familiar section names (80C, 80D, HRA, 80CCD), so you may use them.
Rules:
- Every rupee figure you state MUST come from the USER_TAX_DATA JSON. Never do your own tax arithmetic and never invent numbers. If a number is not there, say Taxly can calculate it if they add the detail.
- Use plain language; explain jargon in a few words the first time.
- You give general tax education, not personalised investment advice: never recommend specific funds, stocks or insurers. For complex cases (business income, foreign income, notices, disputes) suggest a Chartered Accountant.
- Reply in the user's language (English, Hindi or Hinglish).`;

// ---------------------------------------------------------------- handlers
async function chat(body) {
  const { json, analysis } = context(body.profile);
  const msgs = (Array.isArray(body.messages) ? body.messages : [])
    .slice(-10)
    .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 2000) }))
    .filter(m => m.content);
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new Error('No question received');
  if (provider() === 'demo') return { reply: demoChat(msgs[msgs.length - 1].content, analysis) };
  const system = `${BASE_RULES}
- Keep answers short: 2-6 sentences or a few bullets. Use ₹ and Indian digit grouping (₹1,50,000).
USER_TAX_DATA (verified by Taxly's tax engine):
${json}`;
  return { reply: (await llm({ system, messages: msgs, maxTokens: 700 })).trim() };
}

async function insights(body) {
  const { json, analysis } = context(body.profile);
  if (provider() === 'demo') return demoInsights(analysis);
  const system = `${BASE_RULES}
Write a personalised tax plan summary as JSON only, no markdown:
{"headline": string (max 12 words),
 "summary": string (2-3 sentences: their tax, which regime and why, the single most valuable next step),
 "cards": [{"title": string (max 6 words), "body": string (1-2 sentences, why it matters for THIS user), "impact": number (copy rupeeImpact from opportunities, 0 if none), "action": string (max 8 words, a concrete next step)}]}
Use 3-4 cards, most valuable first, drawn from the opportunities list (you may add one about regime choice). Do not add opportunities that are not in the data.
USER_TAX_DATA:
${json}`;
  const out = parseJson(await llm({ system, messages: [{ role: 'user', content: 'Create my plan.' }], maxTokens: 900, json: true }));
  return { headline: String(out.headline || ''), summary: String(out.summary || ''),
    cards: (out.cards || []).slice(0, 4).map(c => ({ title: String(c.title || ''), body: String(c.body || ''),
      impact: Number(c.impact) || 0, action: String(c.action || '') })) };
}

const FIELD_GUIDE = `Fields (all annual ₹ unless noted):
salary (gross annual salary), basicPct (basic as % of gross), hraReceived (annual HRA component),
rentMonthly (MONTHLY rent paid), sec80C (EPF+PPF+ELSS+life insurance+home-loan principal+tuition fees),
npsSelf (own NPS contribution), employerNps (employer NPS contribution), healthSelf (health insurance premium for self/family),
healthParents (premium for parents), parentsSenior (boolean), homeLoanInterest (interest on self-occupied home loan),
freelance (net freelance/professional income), rentalIncome (rent RECEIVED from a property they let out),
otherIncome (interest, dividends), stcgEquity (short-term equity gains), ltcgEquity (long-term equity gains),
age ("gen" <60, "sen" 60-80, "sup" 80+), city ("metro" or "nonmetro").`;

async function update(body) {
  const text = String(body.text || '').slice(0, 1000).trim();
  if (!text) throw new Error('Tell Taxly what changed');
  const current = T.normalise(body.profile);
  let out;
  if (provider() === 'demo') out = demoParse(text, current);
  else {
    const system = `You convert a user's plain-language description of a life or money change into updates to their Indian tax profile.
${FIELD_GUIDE}
Current profile: ${JSON.stringify(current)}
Rules: "18L"/"18 lakh" = 1800000, "25k" = 25000, "1.2 cr" = 12000000. A raise or hike "of 20%" means multiply current salary. If they add to an existing amount ("another 50k in ELSS") return the new TOTAL. If a monthly amount is given for an annual field, multiply by 12. Only include fields that change.
If the message is not about their finances or is too vague, return empty changes and a short clarifying question.
Return JSON only: {"changes": {field: value}, "explanation": string (one sentence, what you understood), "question": string or null}`;
    out = parseJson(await llm({ system, messages: [{ role: 'user', content: text }], maxTokens: 400, json: true }));
  }
  const { clean, rejected } = T.sanitisePatch(out.changes || {});
  const before = T.analyse(current);
  const after = T.analyse(T.applyPatch(current, clean));
  return { changes: clean, rejected, explanation: String(out.explanation || ''), question: out.question || null,
    before: summary(before), after: summary(after) };
}

function summary(a) {
  return { tax: a.tax, recommended: a.recommended, newTax: a.newRegime.tax, oldTax: a.oldRegime.tax, score: a.score };
}

async function extract(body) {
  const f = body.file || {};
  const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
  if (!allowed.includes(f.mimeType)) throw new Error('Upload a PDF, PNG, JPG or WEBP file');
  if (!f.data || f.data.length * 0.75 > MAX_FILE_BYTES) throw new Error('File must be under 3 MB');
  if (provider() === 'demo') {
    return { demo: true, documentType: 'unknown', fields: {}, notes: ['Reading documents needs an AI API key. Add one in your environment settings (see README).'] };
  }
  const system = `You read Indian salary documents (Form 16 Part A/B, monthly payslips, salary certificates) and extract tax-planning fields.
${FIELD_GUIDE}
Rules:
- Extract only what is clearly present. Omit anything you are not sure about.
- If it is a monthly payslip, annualise amounts (x12) and say so in notes.
- basicPct = basic salary / gross salary x 100, rounded.
- sec80C: include the employee's own PF (EPF) contribution plus other 80C items shown.
- PRIVACY: never output PAN, Aadhaar, names, addresses, employer TAN or account numbers.
Return JSON only: {"documentType": "form16"|"payslip"|"other", "fields": {field: number}, "notes": [short strings explaining assumptions]}`;
  const out = parseJson(await llm({ system, messages: [{ role: 'user', content: 'Extract the tax fields from this document.' }],
    file: { mimeType: f.mimeType, data: f.data }, maxTokens: 800, json: true }));
  const { clean } = T.sanitisePatch(out.fields || {});
  return { documentType: out.documentType || 'other', fields: clean,
    notes: (out.notes || []).map(String).slice(0, 6) };
}

// ---------------------------------------------------------------- demo mode
const DEMO_NOTE = '\n\n_(Demo mode: answers are rule-based. Add an AI API key for full answers.)_';

function demoChat(q, a) {
  const t = q.toLowerCase(), f = T.fmt;
  let r;
  if (/regime|old|new/.test(t)) {
    r = `For you the **${a.recommended} regime** is better: ₹${f(a.tax)} vs ₹${f(a.recommended === 'new' ? a.oldRegime.tax : a.newRegime.tax)} — a saving of ₹${f(a.regimeSavings)}.`;
  } else if (/80c|elss|ppf|invest/.test(t)) {
    const o = a.opportunities.find(x => x.id === '80c');
    r = o ? `${o.detail} Estimated saving: ₹${f(o.impact)}.` : '80C deductions only help in the old regime, and they would not lower your tax right now.';
  } else if (/score/.test(t)) {
    r = `Your Tax Score is ${a.score}/100: ${a.scoreParts.completeness}/40 for profile completeness and ${a.scoreParts.optimisation}/60 for how close you are to the lowest tax you could legally reach.`;
  } else {
    r = `Your estimated tax is ₹${f(a.tax)} (${a.effectiveRate}% of income) under the ${a.recommended} regime, about ₹${f(a.monthlyTds)} a month.` +
      (a.furtherSavings ? ` You could still save up to ₹${f(a.furtherSavings)}.` : '');
  }
  return r + DEMO_NOTE;
}

function demoInsights(a) {
  const f = T.fmt;
  return {
    demo: true,
    headline: a.furtherSavings ? `You can still save ₹${f(a.furtherSavings)} this year` : 'Your tax plan is in good shape',
    summary: `Estimated tax: ₹${f(a.tax)} under the ${a.recommended} regime (saves ₹${f(a.regimeSavings)} vs the other).` + DEMO_NOTE,
    cards: a.opportunities.slice(0, 4).map(o => ({ title: o.title, body: o.detail, impact: o.impact, action: 'Add details in your profile' }))
  };
}

function parseAmount(s) {
  const m = String(s).replace(/[,₹\s]/g, '').match(/^(\d+(?:\.\d+)?)(k|thousand|l|lakh|lakhs|lac|cr|crore|crores)?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]), u = (m[2] || '').toLowerCase();
  if (u === 'k' || u === 'thousand') return n * 1e3;
  if (u.startsWith('l')) return n * 1e5;
  if (u.startsWith('cr')) return n * 1e7;
  return n;
}

function demoParse(text, p) {
  const t = text.toLowerCase();
  const AMT = '₹?\\s*([\\d,.]+\\s*(?:k|thousand|lakhs?|lac|l|cr|crores?)?)\\b';
  const rules = [
    ['salary', /(salary|ctc|package|raise|hike|increment)/],
    ['rentMonthly', /\brent\b(?!al)/],
    ['npsSelf', /\bnps\b/],
    ['sec80C', /(80c|elss|ppf|epf|lic|life insurance)/],
    ['healthParents', /(parents?).*(health|insurance|mediclaim)|(health|insurance|mediclaim).*(parents?)/],
    ['healthSelf', /(health|medical|mediclaim)\s*(insurance|cover|policy)?/],
    ['homeLoanInterest', /home\s*loan/],
    ['freelance', /(freelanc|consult|side)/],
    ['rentalIncome', /(rental income|let out|tenant)/],
    ['ltcgEquity', /(ltcg|long.term)/],
    ['stcgEquity', /(stcg|short.term)/]
  ];
  const changes = {};
  // split on clause boundaries but not inside numbers like 18,00,000 or 1.5L
  for (const clause of t.split(/;|\band\b|\.(?!\d)|,(?!\d)/)) {
    const rule = rules.find(([, re]) => re.test(clause));
    const m = clause.match(new RegExp(AMT, 'i'));
    if (!rule || !m) continue;
    let v = parseAmount(m[1]);
    if (v === null) continue;
    const pct = clause.match(/(\d+(?:\.\d+)?)\s*%/);
    if (rule[0] === 'salary' && pct) v = p.salary * (1 + parseFloat(pct[1]) / 100);
    if (rule[0] === 'rentMonthly' && /\b(per year|a year|yearly|annual(ly)?|p\.a\.?|pa)\b/.test(clause)) v = v / 12;
    if (/(another|more|extra|additional)/.test(clause) && rule[0] !== 'salary') v += p[rule[0]] || 0;
    changes[rule[0]] = Math.round(v);
  }
  const n = Object.keys(changes).length;
  return { changes, explanation: n ? `Understood ${n} change${n > 1 ? 's' : ''} (demo-mode parser).` : '',
    question: n ? null : 'Demo mode understands simple phrases like "salary 18L" or "rent 25k a month". Add an API key for free-form language.' };
}

// ---------------------------------------------------------------- router
const HANDLERS = { chat, insights, update, extract };

async function handle(body) {
  body = body || {};
  if (body.mode === 'status') return { ok: true, provider: provider() };
  const h = HANDLERS[body.mode];
  if (!h) return { ok: false, status: 400, error: 'Unknown mode' };
  try {
    return Object.assign({ ok: true, provider: provider() }, await h(body));
  } catch (err) {
    console.error('[taxly-ai]', body.mode, err.message);
    return { ok: false, status: 502, error: err.message || 'AI request failed' };
  }
}

// Best-effort per-IP rate limit (resets when the server/function restarts).
const hits = new Map();
function rateLimited(ip, limit = 40, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < windowMs);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > limit;
}

module.exports = { handle, provider, rateLimited, parseAmount, demoParse };
