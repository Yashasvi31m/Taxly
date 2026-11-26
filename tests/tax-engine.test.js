// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../public/tax-engine.js');

test('new regime: ₹12.75L salary → ₹12L taxable → zero tax (87A rebate)', () => {
  assert.equal(T.computeNew({ salary: 1275000 }).tax, 0);
});

test('new regime: ₹13.75L salary → ₹13L taxable → ₹78,000', () => {
  // 20,000 + 40,000 + 15,000 = 75,000 + 4% cess
  assert.equal(T.computeNew({ salary: 1375000 }).tax, 78000);
});

test('new regime: marginal relief just above ₹12L', () => {
  // taxable 12.1L → slab tax 61,500 capped at 10,000 → 10,400 with cess
  assert.equal(T.computeNew({ salary: 1285000 }).tax, 10400);
});

test('new regime: ₹25.75L salary → ₹3,43,200', () => {
  assert.equal(T.computeNew({ salary: 2575000 }).tax, 343200);
});

test('new regime ignores 80C / 80D / HRA', () => {
  const a = T.computeNew({ salary: 1800000 }).tax;
  const b = T.computeNew({ salary: 1800000, sec80C: 150000, healthSelf: 25000, rentMonthly: 30000 }).tax;
  assert.equal(a, b);
});

test('old regime: ₹10L salary, no deductions → ₹1,06,600', () => {
  assert.equal(T.computeOld({ salary: 1000000 }).tax, 106600);
});

test('old regime: ₹10L with 80C+NPS+80D maxed → ₹59,800', () => {
  const r = T.computeOld({ salary: 1000000, sec80C: 150000, npsSelf: 50000, healthSelf: 25000 });
  assert.equal(r.tax, 59800);
});

test('old regime: 80C is capped at ₹1.5L', () => {
  const a = T.computeOld({ salary: 1500000, sec80C: 150000 }).tax;
  const b = T.computeOld({ salary: 1500000, sec80C: 400000 }).tax;
  assert.equal(a, b);
});

test('old regime: rebate makes ₹5L taxable income tax-free', () => {
  assert.equal(T.computeOld({ salary: 550000 }).tax, 0);
});

test('old regime: senior citizen exemption is higher', () => {
  assert.ok(T.computeOld({ salary: 1000000, age: 'sen' }).tax < T.computeOld({ salary: 1000000 }).tax);
});

test('HRA exemption is the minimum of the three limits', () => {
  // basic 4.8L, HRA 2.4L, rent 3L - 48k = 2.52L, 50% basic = 2.4L
  assert.equal(Math.round(T.hraExemption(T.normalise({ salary: 1200000, rentMonthly: 25000 }))), 240000);
});

test('LTCG: first ₹1.25L exempt, rest at 12.5%', () => {
  const r = T.computeNew({ salary: 0, ltcgEquity: 225000 });
  assert.equal(r.capitalGainsTax, 12500);
});

test('analyse picks the cheaper regime and score is 0-100', () => {
  const a = T.analyse({ salary: 1800000, sec80C: 150000, npsSelf: 50000, healthSelf: 25000,
    rentMonthly: 40000, homeLoanInterest: 0 });
  assert.equal(a.tax, Math.min(a.newRegime.tax, a.oldRegime.tax));
  assert.ok(a.score >= 0 && a.score <= 100);
  assert.equal(a.regimeSavings, Math.abs(a.newRegime.tax - a.oldRegime.tax));
});

test('sanitisePatch drops unknown fields and out-of-range values', () => {
  const { clean, rejected } = T.sanitisePatch({ salary: 1800000, rentMonthly: -5, hacker: 1, city: 'metro' });
  assert.deepEqual(clean, { salary: 1800000, city: 'metro' });
  assert.deepEqual(rejected.sort(), ['hacker', 'rentMonthly']);
});

test('applyPatch marks the right sections as answered', () => {
  const p = T.applyPatch({ salary: 1000000 }, { rentMonthly: 20000, sec80C: 50000 });
  assert.equal(p.answered.rent, true);
  assert.equal(p.answered.investments, true);
});

const ai = require('../lib/ai-core.js');
test('demo parser: amounts, units and monthly rent', () => {
  const base = T.normalise({ salary: 1200000, sec80C: 50000 });
  assert.deepEqual(ai.demoParse('I pay rent 35k a month, 80C 1.5L, NPS 50k and health insurance 25k', base).changes,
    { rentMonthly: 35000, sec80C: 150000, npsSelf: 50000, healthSelf: 25000 });
  assert.equal(ai.demoParse('rent 3.6 lakh per year', base).changes.rentMonthly, 30000);
  assert.equal(ai.demoParse('20% hike', base).changes.salary, 1440000);
  assert.equal(ai.demoParse('another 50k in ELSS', base).changes.sec80C, 100000);
  assert.equal(ai.demoParse('salary 18,00,000', base).changes.salary, 1800000);
});
