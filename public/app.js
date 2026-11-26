/* Taxly v2 — UI. All tax numbers come from TaxEngine; AI calls go to /api/ai. */
(function () {
  'use strict';
  const T = window.TaxEngine;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const rs = (n) => '₹' + T.fmt(n || 0);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------------------ state
  const STORE = 'taxly.v2.profile';
  let profile = load();
  let chatHistory = [];
  let aiProvider = 'unknown';
  let insightsKey = null;

  function load() {
    try { const s = localStorage.getItem(STORE); if (s) return T.normalise(JSON.parse(s)); } catch (e) { /* storage unavailable */ }
    return T.normalise({});
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(profile)); } catch (e) { /* ignore */ } }

  const LABELS = {
    salary: 'Gross annual salary', basicPct: 'Basic salary (% of gross)', hraReceived: 'HRA received (yearly)',
    rentMonthly: 'Monthly rent', sec80C: '80C investments (EPF, PPF, ELSS…)', npsSelf: 'Your NPS — 80CCD(1B)',
    employerNps: "Employer's NPS — 80CCD(2)", homeLoanInterest: 'Home loan interest (yearly)',
    healthSelf: 'Health insurance — self & family', healthParents: 'Health insurance — parents',
    parentsSenior: 'Parents are 60+', freelance: 'Freelance / consulting income', rentalIncome: 'Rent received (yearly)',
    otherIncome: 'Interest & dividends', stcgEquity: 'Short-term equity gains', ltcgEquity: 'Long-term equity gains',
    age: 'Age group', city: 'City type'
  };

  // ------------------------------------------------------------ AI client
  async function api(mode, payload) {
    let res;
    try {
      res = await fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ mode }, payload)) });
    } catch (e) { throw new Error('Cannot reach the Taxly AI server. Are you running it with "npm start" or on Vercel?'); }
    let data;
    try { data = await res.json(); } catch (e) { throw new Error('The AI server is not available on this host (static hosting has no backend).'); }
    if (!data.ok) throw new Error(data.error || 'AI request failed');
    return data;
  }

  async function checkStatus() {
    const pill = $('#ai-status');
    try {
      const s = await api('status', {});
      aiProvider = s.provider;
      const name = { claude: 'AI: Claude', gemini: 'AI: Gemini', demo: 'AI: demo mode' }[s.provider];
      pill.innerHTML = `<span class="dot ${s.provider === 'demo' ? 'demo' : 'live'}"></span><span>${name}</span>`;
      pill.title = s.provider === 'demo' ? 'No API key set — rule-based fallbacks are used' : 'Live AI connected';
    } catch (e) {
      aiProvider = 'offline';
      pill.innerHTML = '<span class="dot"></span><span>AI offline</span>';
      pill.title = e.message;
    }
  }

  // ------------------------------------------------------------ navigation
  const PAGES = ['landing', 'estimator', 'quick', 'profile', 'plan'];
  function go(page) {
    PAGES.forEach(p => $('#page-' + p).classList.toggle('hidden', p !== page));
    if (page === 'estimator') renderEstimator();
    if (page === 'quick') renderQuick();
    if (page === 'profile') renderProfile();
    if (page === 'plan') renderPlan();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try { history.replaceState(null, '', '#' + page); } catch (e) { /* ignore */ }
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-go]');
    if (t) { e.preventDefault(); go(t.dataset.go); }
  });

  // ------------------------------------------------------------ estimator
  function renderEstimator() {
    $('#est-salary').value = Math.min(Math.max(profile.salary, 300000), 5000000);
    $('#est-salary-label').textContent = rs(profile.salary) + (profile.salary >= 5000000 ? '+' : '');
    $('#est-age').value = profile.age;
    $('#est-city').value = profile.city;
  }
  $('#est-salary').addEventListener('input', (e) => {
    profile.salary = Number(e.target.value);
    $('#est-salary-label').textContent = rs(profile.salary) + (profile.salary >= 5000000 ? '+' : '');
  });
  $('#est-age').addEventListener('change', (e) => { profile.age = e.target.value; });
  $('#est-city').addEventListener('change', (e) => { profile.city = e.target.value; });
  $('#btn-estimate').addEventListener('click', () => { profile = T.normalise(profile); save(); go('quick'); });

  function setRing(el, v) { el.style.setProperty('--v', v); }

  // ------------------------------------------------------------ quick result
  function renderQuick() {
    const a = T.analyse(profile);
    $('#q-tax').textContent = rs(a.tax);
    $('#q-regime').textContent = `under the ${a.recommended} regime · ${a.effectiveRate}% of income`;
    $('#q-saved').textContent = rs(a.regimeSavings);
    $('#q-saved-sub').textContent = `vs the ${a.recommended === 'new' ? 'old' : 'new'} regime`;
    $('#q-score').textContent = a.score;
    setRing($('#q-ring'), a.score);
    $('#q-score-text').textContent = a.furtherSavings > 0
      ? `Add your rent, investments and insurance: you could save up to ${rs(a.furtherSavings)} more.`
      : 'Complete your profile to make sure you are not missing anything.';
  }

  // ------------------------------------------------------------ profile
  const SECTIONS = [
    { id: 'salary', icon: '💼', title: 'Salary details', fields: [
      { k: 'salary', money: true },
      { k: 'basicPct', hint: 'Usually 40–50%. Check "Basic" on your payslip.' },
      { k: 'hraReceived', money: true, hint: 'Optional. Leave blank and we estimate it from basic salary.' }] },
    { id: 'rent', icon: '🏠', title: 'Rent (HRA)', none: "I don't pay rent", fields: [
      { k: 'rentMonthly', money: true, hint: 'HRA reduces tax only in the old regime.' }] },
    { id: 'investments', icon: '📈', title: 'Investments & loans', none: 'None yet', fields: [
      { k: 'sec80C', money: true, hint: 'Your EPF contribution counts. Limit ₹1,50,000.' },
      { k: 'npsSelf', money: true, hint: 'Extra ₹50,000 over 80C (old regime).' },
      { k: 'employerNps', money: true, hint: 'Counts in both regimes.' },
      { k: 'homeLoanInterest', money: true, hint: 'Self-occupied house, up to ₹2,00,000 (old regime).' }] },
    { id: 'insurance', icon: '🩺', title: 'Health insurance (80D)', none: "I don't have any", fields: [
      { k: 'healthSelf', money: true }, { k: 'healthParents', money: true }, { k: 'parentsSenior', check: true }] },
    { id: 'income', icon: '➕', title: 'Other income', none: 'Salary is my only income', fields: [
      { k: 'freelance', money: true }, { k: 'rentalIncome', money: true }, { k: 'otherIncome', money: true },
      { k: 'stcgEquity', money: true }, { k: 'ltcgEquity', money: true }] }
  ];

  function sectionSummary(s) {
    if (s.id === 'salary') return rs(profile.salary) + ' / year';
    if (!profile.answered[s.id]) return 'Not added yet';
    const total = s.fields.filter(f => f.money).reduce((t, f) => t + (profile[f.k] || 0), 0);
    if (s.id === 'rent') return profile.rentMonthly ? rs(profile.rentMonthly) + ' / month' : 'No rent';
    return total ? rs(total) + ' added' : 'None';
  }

  function isDone(s) { return s.id === 'salary' ? profile.salary > 0 : !!profile.answered[s.id]; }

  function renderProfile() {
    $('#sections').innerHTML = SECTIONS.map((s, i) => `
      <div class="section ${isDone(s) ? 'done' : ''} ${i === firstOpen() ? 'open' : ''}" data-sec="${s.id}">
        <button class="section-head" data-toggle="${s.id}">
          <span class="tick">✓</span>
          <span><b>${s.icon} ${s.title}</b><br><span class="xs muted" data-sum="${s.id}">${esc(sectionSummary(s))}</span></span>
          <span class="chev">▾</span>
        </button>
        <div class="section-body">
          ${s.fields.map(f => f.check
            ? `<label class="check mb"><input type="checkbox" data-k="${f.k}" ${profile[f.k] ? 'checked' : ''}> ${LABELS[f.k]}</label>`
            : `<label class="field"><span>${LABELS[f.k]}</span>
                <div class="${f.money ? 'money' : ''}"><input class="input" type="number" min="0" inputmode="numeric" data-k="${f.k}"
                  value="${profile[f.k] === null || (profile[f.k] === 0 && f.k !== 'salary') ? '' : profile[f.k]}" placeholder="${f.k === 'hraReceived' ? 'Estimate for me' : '0'}"></div>
                ${f.hint ? `<small>${f.hint}</small>` : ''}</label>`).join('')}
          <div class="row wrap">
            <button class="btn btn-primary" data-done="${s.id}">Save</button>
            ${s.none ? `<button class="btn btn-outline" data-none="${s.id}">${s.none}</button>` : ''}
          </div>
        </div>
      </div>`).join('');
    updateProgress();
  }

  function firstOpen() { const i = SECTIONS.findIndex(s => !isDone(s)); return i; }

  function updateProgress() {
    const a = T.analyse(profile);
    $('#progress-text').textContent = `${a.completedSections} of ${a.totalSections} completed`;
    $('#progress-bar').style.width = (a.completedSections / a.totalSections * 100) + '%';
    SECTIONS.forEach(s => {
      const el = $(`[data-sec="${s.id}"]`); if (!el) return;
      el.classList.toggle('done', isDone(s));
      $(`[data-sum="${s.id}"]`).textContent = sectionSummary(s);
    });
  }

  $('#sections').addEventListener('input', (e) => {
    const k = e.target.dataset.k; if (!k) return;
    if (e.target.type === 'checkbox') profile[k] = e.target.checked;
    else if (k === 'hraReceived') profile[k] = e.target.value === '' ? null : Number(e.target.value);
    else profile[k] = Number(e.target.value) || 0;
    profile = T.normalise(profile); save(); updateProgress();
  });
  $('#sections').addEventListener('click', (e) => {
    const tg = e.target.closest('[data-toggle]');
    if (tg) { $(`[data-sec="${tg.dataset.toggle}"]`).classList.toggle('open'); return; }
    const done = e.target.closest('[data-done]'), none = e.target.closest('[data-none]');
    const id = (done || none || {}).dataset ? (done || none).dataset.done || (done || none).dataset.none : null;
    if (!id) return;
    const s = SECTIONS.find(x => x.id === id);
    if (none) s.fields.forEach(f => { profile[f.k] = f.check ? false : 0; });
    profile.answered[id] = true; save();
    renderProfile();
  });

  // AI fill tabs
  $$('#ai-fill .tab').forEach(t => t.addEventListener('click', () => {
    $$('#ai-fill .tab').forEach(x => x.classList.toggle('active', x === t));
    $$('#ai-fill [data-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== t.dataset.tab));
  }));

  // Shared "proposed changes" view used by upload, describe-in-words and what-if.
  function showChanges(box, { changes, explanation, question, notes, rejected }, opts) {
    const keys = Object.keys(changes || {});
    if (!keys.length) {
      box.innerHTML = `<div class="note">${esc(question || explanation || 'No changes found.')}</div>` +
        (notes || []).map(n => `<div class="note">${esc(n)}</div>`).join('');
      return;
    }
    const before = T.analyse(profile);
    const next = T.applyPatch(profile, changes);
    const after = T.analyse(next);
    const d = after.tax - before.tax;
    const val = (k, v) => v === null || v === undefined ? '—' : k === 'basicPct' ? v + '%' : typeof v === 'boolean' ? (v ? 'Yes' : 'No')
      : k === 'age' || k === 'city' ? v : rs(v);
    box.innerHTML = `<div class="diff">
      ${explanation ? `<p class="small mb">✦ ${esc(explanation)}</p>` : ''}
      <table>${keys.map(k => `<tr><td>${LABELS[k] || esc(k)}</td><td class="muted">${val(k, profile[k])} → </td><td>${val(k, changes[k])}</td></tr>`).join('')}</table>
      <div class="row between mt"><span class="small">Tax: ${rs(before.tax)} → <b>${rs(after.tax)}</b> (${after.recommended} regime)</span>
        <span class="${d < 0 ? 'delta-down' : d > 0 ? 'delta-up' : 'muted'}">${d < 0 ? '▼ ' + rs(-d) : d > 0 ? '▲ ' + rs(d) : 'no change'}</span></div>
      ${(notes || []).map(n => `<div class="note">${esc(n)}</div>`).join('')}
      ${question ? `<div class="note">${esc(question)}</div>` : ''}
      ${rejected && rejected.length ? `<div class="note">Ignored: ${rejected.map(esc).join(', ')}</div>` : ''}
      <div class="row mt"><button class="btn btn-primary" data-apply>${opts.applyLabel || 'Apply changes'}</button>
      <button class="btn btn-outline" data-discard>Discard</button></div></div>`;
    $('[data-apply]', box).onclick = () => { profile = next; save(); insightsKey = null; box.innerHTML = ''; opts.onApply && opts.onApply(); };
    $('[data-discard]', box).onclick = () => { box.innerHTML = ''; };
  }

  function busy(box, text) { box.innerHTML = `<div class="diff"><div class="small muted">✦ ${esc(text)}</div><div class="skeleton"></div><div class="skeleton" style="width:70%"></div></div>`; }
  function fail(box, err) { box.innerHTML = `<div class="error">${esc(err.message || err)}</div>`; }

  $('#btn-words').addEventListener('click', async () => {
    const text = $('#words-input').value.trim(); const box = $('#fill-result');
    if (!text) return;
    busy(box, 'Reading what you wrote…');
    try {
      const r = await api('update', { text, profile });
      showChanges(box, r, { applyLabel: 'Add to my profile', onApply: () => { $('#words-input').value = ''; renderProfile(); } });
    } catch (e) { fail(box, e); }
  });

  // Upload
  const drop = $('#drop');
  ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
  $('#file-input').addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ''; });

  async function handleFile(file) {
    const box = $('#fill-result');
    if (file.size > 3 * 1024 * 1024) return fail(box, 'File must be under 3 MB.');
    busy(box, `Reading ${file.name}… (PAN and personal details are ignored)`);
    try {
      const data = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result).split(',')[1]);
        fr.onerror = () => rej(new Error('Could not read file'));
        fr.readAsDataURL(file);
      });
      const r = await api('extract', { file: { mimeType: file.type, data } });
      const label = { form16: 'Form 16', payslip: 'payslip' }[r.documentType] || 'document';
      showChanges(box, { changes: r.fields, notes: r.notes,
        explanation: Object.keys(r.fields).length ? `Found these details in your ${label}. Check them before applying.` : '' },
        { applyLabel: 'Use these details', onApply: renderProfile });
    } catch (e) { fail(box, e); }
  }

  $('#btn-landing-upload').addEventListener('click', () => { go('profile'); setTimeout(() => $('#file-input').click(), 300); });

  // ------------------------------------------------------------ plan
  function regimeCard(r, a) {
    const best = a.recommended === r.regime;
    return `<div class="card regime ${best ? 'best' : ''}">
      ${best ? '<span class="rec">✓ Recommended</span>' : ''}
      <h3>${r.regime === 'new' ? 'New regime' : 'Old regime'}</h3>
      <ul class="lines">
        <li><span>Gross income</span><span>${rs(a.grossIncome)}</span></li>
        ${r.deductions.map(d => `<li><span class="muted">− ${esc(d.label)}</span><span class="green">−${rs(d.amount)}</span></li>`).join('')}
        <li><span>Taxable income (slab)</span><span>${rs(r.normalIncome)}</span></li>
        <li><span class="muted">Tax on slabs</span><span>${rs(r.slabTax)}</span></li>
        ${r.rebate ? `<li><span class="muted">− Rebate (87A)</span><span class="green">−${rs(r.rebate)}</span></li>` : ''}
        ${r.capitalGainsTax ? `<li><span class="muted">+ Capital gains tax</span><span>${rs(r.capitalGainsTax)}</span></li>` : ''}
        ${r.surcharge ? `<li><span class="muted">+ Surcharge</span><span>${rs(r.surcharge)}</span></li>` : ''}
        <li><span class="muted">+ Cess (4%)</span><span>${rs(r.cess)}</span></li>
        <li class="total"><span>Total tax</span><span>${rs(r.tax)}</span></li>
      </ul></div>`;
  }

  function deadlines(a) {
    const now = new Date();
    const extra = profile.freelance + profile.otherIncome + profile.rentalIncome + profile.stcgEquity + profile.ltcgEquity > 0;
    const list = [
      { d: '2026-12-15', t: 'Advance tax: 3rd instalment (75% of tax on non-salary income)', show: extra },
      { d: '2027-01-31', t: 'Submit investment proofs to your employer (dates vary; usually Jan–Feb)', show: a.recommended === 'old' },
      { d: '2027-03-15', t: 'Advance tax: final instalment', show: extra },
      { d: '2027-03-31', t: 'Last day for old-regime tax-saving investments (80C, 80D, NPS) for FY 2026-27', show: true },
      { d: '2027-06-15', t: 'Employer issues Form 16. Upload it to Taxly to check your plan.', show: true },
      { d: '2027-07-31', t: 'ITR filing due date for most salaried taxpayers (confirm on the e-filing portal)', show: true }
    ];
    return list.filter(x => x.show && new Date(x.d) >= now).map(x => {
      const dt = new Date(x.d);
      return `<li><span class="date">${dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span><span>${esc(x.t)}</span></li>`;
    }).join('');
  }

  function renderPlan() {
    profile = T.normalise(profile);
    const a = T.analyse(profile);
    $('#plan-fy').textContent = a.fy;
    $('#p-tax').textContent = rs(a.tax);
    $('#p-rate').textContent = `${a.recommended} regime · ${a.effectiveRate}% effective rate`;
    const top = a.opportunities.find(o => o.impact > 0);
    const further = a.furtherSavings || (top ? top.impact : 0);
    $('#p-further').textContent = rs(further);
    $('#p-further-sub').textContent = a.furtherSavings ? 'with 80C, NPS & health insurance'
      : top ? 'via: ' + top.title : 'you are already near the minimum';
    $('#p-score').textContent = a.score;
    setRing($('#p-ring'), a.score);
    $('#p-score-parts').textContent = `Profile ${a.scoreParts.completeness}/40 · Optimisation ${a.scoreParts.optimisation}/60`;
    $('#regimes').innerHTML = regimeCard(a.newRegime, a) + regimeCard(a.oldRegime, a);
    $('#p-monthly').textContent = rs(a.monthlyTds) + ' / month';
    const now = new Date(); const fyEnd = new Date(now.getMonth() >= 3 ? now.getFullYear() + 1 : now.getFullYear(), 2, 31);
    const monthsLeft = (fyEnd.getFullYear() - now.getFullYear()) * 12 + fyEnd.getMonth() - now.getMonth() + 1;
    $('#p-months-left').textContent = `${monthsLeft} salary month${monthsLeft === 1 ? '' : 's'} left in this financial year. ` +
      (a.furtherSavings > 0 ? `Acting now spreads ${rs(a.furtherSavings)} of savings over the remaining months.` : '');
    $('#deadlines').innerHTML = deadlines(a) || '<li class="muted">No upcoming dates.</li>';
    $('#whatif-chips').innerHTML = ['I get a 20% hike', 'I start paying ₹25k rent', 'I invest ₹1.5L in 80C', 'I add ₹50k NPS', 'Parents health insurance ₹30k']
      .map(c => `<button class="chip" data-whatif="${esc(c)}">${esc(c)}</button>`).join('');
    loadInsights(false);
  }

  async function loadInsights(force) {
    const key = JSON.stringify(profile);
    if (!force && key === insightsKey) return;
    insightsKey = key;
    const a = T.analyse(profile);
    $('#ai-headline').innerHTML = '<div class="skeleton" style="width:60%;height:20px"></div>';
    $('#ai-summary').innerHTML = '<div class="skeleton"></div><div class="skeleton" style="width:80%"></div>';
    $('#ai-cards').innerHTML = '';
    let data;
    try { data = await api('insights', { profile }); }
    catch (e) {
      data = { headline: a.furtherSavings ? `You can still save ${rs(a.furtherSavings)}` : 'Your plan looks good',
        summary: `AI is unavailable (${e.message}). Showing Taxly's built-in recommendations instead.`,
        cards: a.opportunities.slice(0, 4).map(o => ({ title: o.title, body: o.detail, impact: o.impact, action: '' })) };
    }
    if (key !== insightsKey) return; // profile changed while waiting
    $('#ai-headline').textContent = data.headline;
    $('#ai-summary').innerHTML = md(data.summary);
    $('#ai-cards').innerHTML = (data.cards || []).map(c => `
      <div class="card insight">
        <div class="row between"><b>${esc(c.title)}</b>${c.impact > 0 ? `<span class="impact">Save ${rs(c.impact)}</span>` : ''}</div>
        <p class="small muted mt">${esc(c.body)}</p>
        ${c.action ? `<div class="action">→ ${esc(c.action)}</div>` : ''}
      </div>`).join('') || '<p class="small muted">No further actions: you are already close to the minimum tax for your profile.</p>';
  }
  $('#btn-regen').addEventListener('click', () => loadInsights(true));

  async function simulate(text) {
    const box = $('#whatif-result');
    $('#whatif-input').value = text;
    busy(box, 'Simulating…');
    try {
      const r = await api('update', { text, profile });
      showChanges(box, r, { applyLabel: 'Apply to my plan', onApply: renderPlan });
    } catch (e) { fail(box, e); }
  }
  $('#btn-whatif').addEventListener('click', () => { const t = $('#whatif-input').value.trim(); if (t) simulate(t); });
  $('#whatif-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-whatif').click(); });
  $('#whatif-chips').addEventListener('click', e => { const c = e.target.closest('[data-whatif]'); if (c) simulate(c.dataset.whatif); });

  // ------------------------------------------------------------ chat
  function md(s) {
    const blocks = esc(s).split(/\n{2,}/);
    return blocks.map(b => {
      const lines = b.split('\n');
      const inline = (x) => x.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\W)_(.+?)_(?=\W|$)/g, '$1<i>$2</i>');
      if (lines.every(l => /^\s*([-*•]|\d+\.)\s+/.test(l))) return '<ul>' + lines.map(l => '<li>' + inline(l.replace(/^\s*([-*•]|\d+\.)\s+/, '')) + '</li>').join('') + '</ul>';
      return '<p>' + lines.map(inline).join('<br>') + '</p>';
    }).join('');
  }

  const SUGGESTIONS = ['Which regime is better for me?', 'Why is my tax this much?', 'How can I save more?', 'Explain my Tax Score', 'What is HRA?'];
  function renderChat(typing) {
    const box = $('#chat-msgs');
    if (!chatHistory.length) {
      box.innerHTML = `<div class="msg bot">${md(`Hi! I'm Taxly. Your estimated tax is **${rs(T.analyse(profile).tax)}**. Ask me anything: why it's this amount, which regime to pick, or how to save more.`)}</div>`;
    } else {
      box.innerHTML = chatHistory.map(m => `<div class="msg ${m.role === 'user' ? 'user' : 'bot'}">${m.role === 'user' ? esc(m.content) : md(m.content)}</div>`).join('');
    }
    if (typing) box.innerHTML += '<div class="msg bot typing"><span></span><span></span><span></span></div>';
    box.scrollTop = box.scrollHeight;
    $('#chat-sugg').innerHTML = chatHistory.length > 2 ? '' : SUGGESTIONS.map(s => `<button class="chip" data-q="${esc(s)}">${esc(s)}</button>`).join('');
  }
  async function ask(q) {
    chatHistory.push({ role: 'user', content: q });
    renderChat(true);
    try {
      const r = await api('chat', { profile, messages: chatHistory.filter(m => !m.error) });
      chatHistory.push({ role: 'assistant', content: r.reply });
    } catch (e) {
      chatHistory.push({ role: 'assistant', content: '⚠️ ' + e.message, error: true });
    }
    renderChat(false);
  }
  $('#chat-fab').addEventListener('click', () => { $('#chat').classList.remove('hidden'); $('#chat-fab').classList.add('hidden'); renderChat(false); $('#chat-input').focus(); });
  $('#chat-close').addEventListener('click', () => { $('#chat').classList.add('hidden'); $('#chat-fab').classList.remove('hidden'); });
  $('#chat-form').addEventListener('submit', e => { e.preventDefault(); const q = $('#chat-input').value.trim(); if (!q) return; $('#chat-input').value = ''; ask(q); });
  $('#chat-sugg').addEventListener('click', e => { const c = e.target.closest('[data-q]'); if (c) ask(c.dataset.q); });

  // ------------------------------------------------------------ boot
  checkStatus();
  const start = (location.hash || '').slice(1);
  go(PAGES.includes(start) ? start : 'landing');
})();
