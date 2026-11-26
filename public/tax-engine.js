/*
 * Taxly v2 — deterministic tax engine (FY 2026-27, resident individuals).
 *
 * Design rule: the AI never does tax arithmetic. Every number shown in the
 * app comes from this file; the AI only explains, prioritises and extracts.
 *
 * Rules (unchanged by Budget 2026 for FY 2026-27):
 *  New regime: 0-4L nil, 4-8L 5%, 8-12L 10%, 12-16L 15%, 16-20L 20%,
 *              20-24L 25%, >24L 30%. Std deduction 75,000. Rebate up to
 *              60,000 when total income <= 12L (with marginal relief).
 *  Old regime: 2.5L / 3L (60-80) / 5L (80+) exemption, 5% / 20% / 30%.
 *              Std deduction 50,000. Rebate up to 12,500 when income <= 5L.
 *  Health & education cess 4%. Surcharge above 50L.
 * Simplifications are listed in README.md (no surcharge marginal relief,
 * no set-off of the unused exemption limit against capital gains, etc.).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TaxEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FY = 'FY 2026-27';

  const DEFAULT_PROFILE = {
    salary: 1200000,        // gross annual salary (CTC minus employer PF etc.)
    age: 'gen',             // 'gen' (<60) | 'sen' (60-80) | 'sup' (80+)
    city: 'metro',          // 'metro' | 'nonmetro' (for HRA)
    basicPct: 40,           // basic salary as % of gross
    hraReceived: null,      // annual HRA component; null = estimate from basic
    rentMonthly: 0,
    sec80C: 0,              // EPF, PPF, ELSS, life insurance, principal, fees
    npsSelf: 0,             // 80CCD(1B), up to 50,000 (old regime)
    employerNps: 0,         // 80CCD(2), allowed in both regimes
    healthSelf: 0,          // 80D premium for self/family
    healthParents: 0,       // 80D premium for parents
    parentsSenior: false,
    homeLoanInterest: 0,    // 24(b) self-occupied, up to 2L (old regime)
    freelance: 0,           // professional / freelance income (net)
    rentalIncome: 0,        // annual rent received from let-out property
    otherIncome: 0,         // interest, dividends etc.
    stcgEquity: 0,          // listed equity STCG (sec 111A equivalent), 20%
    ltcgEquity: 0,          // listed equity LTCG, 12.5% above 1.25L
    answered: {}            // which profile sections the user has completed
  };

  const LIMITS = {
    sec80C: 150000, npsSelf: 50000, homeLoanInterest: 200000,
    health: 25000, healthSenior: 50000, ltcgExempt: 125000
  };

  const round = (n) => Math.round(n);
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

  function normalise(p) {
    const out = Object.assign({}, DEFAULT_PROFILE, p || {});
    for (const k of Object.keys(DEFAULT_PROFILE)) {
      if (typeof DEFAULT_PROFILE[k] === 'number') out[k] = num(out[k]);
    }
    out.basicPct = clamp(out.basicPct || 40, 10, 100);
    if (!['gen', 'sen', 'sup'].includes(out.age)) out.age = 'gen';
    if (!['metro', 'nonmetro'].includes(out.city)) out.city = 'metro';
    out.parentsSenior = !!out.parentsSenior;
    out.answered = Object.assign({}, out.answered || {});
    if (p && p.hraReceived !== null && p.hraReceived !== undefined && p.hraReceived !== '') {
      out.hraReceived = num(p.hraReceived);
    } else out.hraReceived = null;
    return out;
  }

  function slabTax(income, slabs) {
    // slabs: [[upto, rate], ...] last upto = Infinity
    let tax = 0, prev = 0;
    for (const [upto, rate] of slabs) {
      if (income <= prev) break;
      tax += (Math.min(income, upto) - prev) * rate;
      prev = upto;
    }
    return tax;
  }

  const NEW_SLABS = [[400000, 0], [800000, 0.05], [1200000, 0.10], [1600000, 0.15],
    [2000000, 0.20], [2400000, 0.25], [Infinity, 0.30]];

  function oldSlabs(age) {
    const ex = age === 'sup' ? 500000 : age === 'sen' ? 300000 : 250000;
    return [[ex, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]]
      .filter(([upto], i, arr) => i === 0 || upto > arr[0][0]);
  }

  function surchargeRate(totalIncome, regime) {
    if (totalIncome > 50000000) return regime === 'new' ? 0.25 : 0.37;
    if (totalIncome > 20000000) return 0.25;
    if (totalIncome > 10000000) return 0.15;
    if (totalIncome > 5000000) return 0.10;
    return 0;
  }

  function capitalGainsTax(p) {
    const stcg = p.stcgEquity * 0.20;
    const ltcgTaxable = Math.max(0, p.ltcgEquity - LIMITS.ltcgExempt);
    return { tax: stcg + ltcgTaxable * 0.125, ltcgTaxable };
  }

  function basicSalary(p) { return p.salary * p.basicPct / 100; }

  function hraExemption(p) {
    if (!p.rentMonthly || !p.salary) return 0;
    const basic = basicSalary(p);
    const hra = p.hraReceived !== null ? p.hraReceived : basic * (p.city === 'metro' ? 0.5 : 0.4);
    const rentAnnual = p.rentMonthly * 12;
    return Math.max(0, Math.min(hra, rentAnnual - 0.1 * basic, basic * (p.city === 'metro' ? 0.5 : 0.4)));
  }

  function finish(regime, normalIncome, slabT, rebate, cg, extra) {
    const totalIncome = normalIncome + cg.cgIncome;
    const afterRebate = Math.max(0, slabT - rebate);
    const sRate = surchargeRate(totalIncome, regime);
    const surcharge = afterRebate * sRate + cg.tax * Math.min(sRate, 0.15);
    const beforeCess = afterRebate + cg.tax + surcharge;
    const cess = beforeCess * 0.04;
    return Object.assign({
      regime,
      normalIncome: round(normalIncome),
      totalIncome: round(totalIncome),
      slabTax: round(slabT),
      rebate: round(Math.min(rebate, slabT)),
      capitalGainsTax: round(cg.tax),
      surcharge: round(surcharge),
      cess: round(cess),
      tax: round(beforeCess + cess)
    }, extra);
  }

  function computeNew(pIn) {
    const p = normalise(pIn);
    const basic = basicSalary(p);
    const stdDed = p.salary > 0 ? Math.min(75000, p.salary) : 0;
    const empNps = Math.min(p.employerNps, 0.14 * basic);
    const salaryIncome = Math.max(0, p.salary - stdDed - empNps);
    const houseProperty = p.rentalIncome * 0.7; // 30% standard deduction
    const normalIncome = salaryIncome + houseProperty + p.freelance + p.otherIncome;
    const cg = capitalGainsTax(p);
    cg.cgIncome = p.stcgEquity + p.ltcgEquity;
    let t = slabTax(normalIncome, NEW_SLABS);
    const totalIncome = normalIncome + cg.cgIncome;
    let rebate = 0;
    if (totalIncome <= 1200000) rebate = Math.min(t, 60000);
    else if (normalIncome > 1200000) t = Math.min(t, normalIncome - 1200000); // marginal relief
    return finish('new', normalIncome, t, rebate, cg, {
      deductions: [
        { label: 'Standard deduction', amount: round(stdDed) },
        { label: "Employer's NPS — 80CCD(2)", amount: round(empNps) }
      ].filter(d => d.amount > 0)
    });
  }

  function computeOld(pIn) {
    const p = normalise(pIn);
    const basic = basicSalary(p);
    const stdDed = p.salary > 0 ? Math.min(50000, p.salary) : 0;
    const hra = hraExemption(p);
    const salaryIncome = Math.max(0, p.salary - stdDed - hra);
    const interest = Math.min(p.homeLoanInterest, LIMITS.homeLoanInterest);
    const houseProperty = Math.max(p.rentalIncome * 0.7 - interest, -200000);
    const gross = Math.max(0, salaryIncome + houseProperty + p.freelance + p.otherIncome);
    const selfLimit = p.age === 'gen' ? LIMITS.health : LIMITS.healthSenior;
    const parentLimit = p.parentsSenior ? LIMITS.healthSenior : LIMITS.health;
    const ded = {
      c80: Math.min(p.sec80C, LIMITS.sec80C),
      nps: Math.min(p.npsSelf, LIMITS.npsSelf),
      empNps: Math.min(p.employerNps, 0.10 * basic),
      d80: Math.min(p.healthSelf, selfLimit) + Math.min(p.healthParents, parentLimit)
    };
    const chapterVIA = ded.c80 + ded.nps + ded.empNps + ded.d80;
    const normalIncome = Math.max(0, gross - chapterVIA);
    const cg = capitalGainsTax(p);
    cg.cgIncome = p.stcgEquity + p.ltcgEquity;
    const t = slabTax(normalIncome, oldSlabs(p.age));
    const rebate = normalIncome + cg.cgIncome <= 500000 ? Math.min(t, 12500) : 0;
    return finish('old', normalIncome, t, rebate, cg, {
      deductions: [
        { label: 'Standard deduction', amount: round(stdDed) },
        { label: 'HRA exemption', amount: round(hra) },
        { label: 'Home loan interest — 24(b)', amount: round(interest) },
        { label: '80C investments', amount: round(ded.c80) },
        { label: 'NPS — 80CCD(1B)', amount: round(ded.nps) },
        { label: "Employer's NPS — 80CCD(2)", amount: round(ded.empNps) },
        { label: 'Health insurance — 80D', amount: round(ded.d80) }
      ].filter(d => d.amount > 0)
    });
  }

  // What the user could reach if they used the common, legal levers fully.
  function potentialProfile(p) {
    const selfLimit = p.age === 'gen' ? LIMITS.health : LIMITS.healthSenior;
    return Object.assign({}, p, {
      sec80C: Math.max(p.sec80C, LIMITS.sec80C),
      npsSelf: Math.max(p.npsSelf, LIMITS.npsSelf),
      healthSelf: Math.max(p.healthSelf, selfLimit)
    });
  }

  const SECTIONS = ['salary', 'rent', 'investments', 'insurance', 'income'];

  function analyse(pIn) {
    const p = normalise(pIn);
    const newR = computeNew(p);
    const oldR = computeOld(p);
    const best = newR.tax <= oldR.tax ? newR : oldR;
    const worst = best === newR ? oldR : newR;
    const pot = potentialProfile(p);
    const potentialTax = Math.min(computeNew(pot).tax, computeOld(pot).tax);
    const furtherSavings = Math.max(0, best.tax - potentialTax);

    const answered = SECTIONS.filter(s => s === 'salary' ? p.salary > 0 : p.answered[s]).length;
    const completeness = round(40 * answered / SECTIONS.length);
    const optimisation = best.tax === 0 ? 60 : round(60 * Math.min(1, potentialTax / best.tax));
    const score = clamp(completeness + optimisation, 0, 100);

    const totalGross = p.salary + p.freelance + p.rentalIncome + p.otherIncome + p.stcgEquity + p.ltcgEquity;
    return {
      fy: FY,
      profile: p,
      newRegime: newR,
      oldRegime: oldR,
      recommended: best.regime,
      tax: best.tax,
      regimeSavings: worst.tax - best.tax,
      potentialTax,
      furtherSavings,
      score,
      scoreParts: { completeness, optimisation },
      completedSections: answered,
      totalSections: SECTIONS.length,
      grossIncome: round(totalGross),
      effectiveRate: totalGross > 0 ? Math.round(best.tax / totalGross * 1000) / 10 : 0,
      monthlyTds: round(best.tax / 12),
      opportunities: opportunities(p, newR, oldR, best)
    };
  }

  // Deterministic, rule-based opportunities. Each has a computed rupee impact
  // so the AI layer can explain them without inventing numbers.
  function opportunities(p, newR, oldR, best) {
    const out = [];
    const bestTax = best.tax;
    const tryChange = (patch) => {
      const q = Object.assign({}, p, patch);
      return Math.max(0, bestTax - Math.min(computeNew(q).tax, computeOld(q).tax));
    };

    if (p.sec80C < LIMITS.sec80C) {
      const s = tryChange({ sec80C: LIMITS.sec80C });
      if (s > 0) out.push({ id: '80c', title: 'Fill your 80C limit', impact: s,
        detail: `You have used ₹${fmt(p.sec80C)} of the ₹1,50,000 80C limit. Investing the remaining ₹${fmt(LIMITS.sec80C - p.sec80C)} (EPF/PPF/ELSS/term insurance) lowers tax in the old regime.` });
    }
    if (p.npsSelf < LIMITS.npsSelf) {
      const s = tryChange({ npsSelf: LIMITS.npsSelf });
      if (s > 0) out.push({ id: 'nps', title: 'Add NPS under 80CCD(1B)', impact: s,
        detail: 'An extra ₹50,000 NPS deduction is available over and above 80C in the old regime.' });
    }
    const selfLimit = p.age === 'gen' ? LIMITS.health : LIMITS.healthSenior;
    if (p.healthSelf < selfLimit) {
      const s = tryChange({ healthSelf: selfLimit });
      if (s > 0) out.push({ id: '80d', title: 'Health insurance (80D)', impact: s,
        detail: `Premiums up to ₹${fmt(selfLimit)} for self & family are deductible in the old regime — and the cover protects you anyway.` });
    }
    if (p.employerNps === 0 && p.salary > 1000000) {
      const s = tryChange({ employerNps: 0.10 * basicSalary(p) });
      if (s > 0) out.push({ id: 'empnps', title: "Ask HR about employer NPS", impact: s,
        detail: "Restructuring part of your CTC as employer NPS contribution (80CCD(2)) is deductible even in the new regime." });
    }
    if (p.rentMonthly > 0 && best.regime === 'new' && oldR.tax - newR.tax < 30000) {
      out.push({ id: 'hra', title: 'Re-check regime with your HRA', impact: 0,
        detail: 'You pay rent, and HRA only counts in the old regime. You are close to the break-even point — adding a few more deductions could flip the better regime.' });
    }
    if (p.freelance > 0) {
      out.push({ id: '44ada', title: 'Freelance income: presumptive scheme', impact: 0,
        detail: 'Eligible professionals with receipts within the limit can declare 50% of receipts as income under the presumptive scheme (44ADA). Confirm eligibility with a CA.' });
    }
    if (p.ltcgEquity === 0 && p.stcgEquity === 0) {
      out.push({ id: 'ltcg', title: 'Tax-free equity gains up to ₹1.25L', impact: 0,
        detail: 'Long-term gains on listed equity up to ₹1,25,000 a year are tax-free. Booking and reinvesting gains each year ("harvesting") uses this allowance.' });
    }
    out.sort((a, b) => b.impact - a.impact);
    return out.map(o => Object.assign(o, { impact: round(o.impact) }));
  }

  function fmt(n) { return round(n).toLocaleString('en-IN'); }

  // Fields the AI is allowed to change, with sanity bounds.
  const EDITABLE = {
    salary: [0, 500000000], basicPct: [10, 100], hraReceived: [0, 100000000],
    rentMonthly: [0, 2000000], sec80C: [0, 10000000], npsSelf: [0, 10000000],
    employerNps: [0, 10000000], healthSelf: [0, 1000000], healthParents: [0, 1000000],
    homeLoanInterest: [0, 10000000], freelance: [0, 500000000], rentalIncome: [0, 100000000],
    otherIncome: [0, 500000000], stcgEquity: [0, 500000000], ltcgEquity: [0, 500000000]
  };
  const SECTION_OF = {
    salary: 'salary', basicPct: 'salary', hraReceived: 'salary', rentMonthly: 'rent',
    sec80C: 'investments', npsSelf: 'investments', employerNps: 'investments',
    healthSelf: 'insurance', healthParents: 'insurance', parentsSenior: 'insurance',
    homeLoanInterest: 'investments', freelance: 'income', rentalIncome: 'income',
    otherIncome: 'income', stcgEquity: 'income', ltcgEquity: 'income'
  };

  // Validate an AI-proposed patch; drop anything unknown or out of range.
  function sanitisePatch(patch) {
    const clean = {}, rejected = [];
    for (const [k, v] of Object.entries(patch || {})) {
      if (k === 'age' && ['gen', 'sen', 'sup'].includes(v)) clean.age = v;
      else if (k === 'city' && ['metro', 'nonmetro'].includes(v)) clean.city = v;
      else if (k === 'parentsSenior' && typeof v === 'boolean') clean.parentsSenior = v;
      else if (EDITABLE[k] && Number.isFinite(Number(v)) && v !== null && v !== '' &&
               Number(v) >= EDITABLE[k][0] && Number(v) <= EDITABLE[k][1]) clean[k] = Math.round(Number(v));
      else rejected.push(k);
    }
    return { clean, rejected };
  }

  function applyPatch(profile, patch) {
    const p = normalise(profile);
    const next = Object.assign({}, p, patch, { answered: Object.assign({}, p.answered) });
    for (const k of Object.keys(patch)) if (SECTION_OF[k]) next.answered[SECTION_OF[k]] = true;
    return normalise(next);
  }

  return { FY, DEFAULT_PROFILE, LIMITS, EDITABLE, normalise, computeNew, computeOld,
    analyse, hraExemption, sanitisePatch, applyPatch, fmt };
});
