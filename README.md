# Taxly: AI-powered, year-round tax planning for Indian taxpayers

> Taxly turns tax from a deadline into a discipline.

Taxly is a tax-planning assistant for early-career salaried Indians (22–32) who find tax jargon-heavy and only think about it at filing time. It combines a deterministic FY 2026-27 tax engine with four AI features.

## Features

### AI features
1. **Ask Taxly (chat assistant):** answers questions like *"why is my tax this much?"* or *"which regime should I pick?"* in plain English, Hindi or Hinglish, grounded in the user's own computed numbers.
2. **AI tax plan:** a personalised headline, summary and prioritised action cards, generated from the engine's opportunity list.
3. **Form 16 / payslip auto-fill:** upload a PDF or photo, and the AI extracts salary, basic, HRA, EPF/80C, NPS and so on. The user reviews the changes before applying them. PAN, names and IDs are never extracted.
4. **Life updates and what-if simulator in plain language:** *"Got a 20% hike and moved to a ₹30k flat"* becomes structured profile changes, with a before/after comparison of both regimes before anything is committed.

### Engineering
- **Correct FY 2026-27 rules.** Taxly computes both regimes fully: new-regime slabs (4/8/12/16/20/24L), ₹60k rebate with marginal relief, ₹75k standard deduction, old-regime HRA exemption (min of 3 rules), 80C, 80CCD(1B), 80CCD(2), 80D, 24(b), equity STCG/LTCG, surcharge and cess.
- **"AI for language, code for numbers."** The LLM never does tax arithmetic. The server recomputes every figure with the deterministic engine before prompting, and the model is instructed to quote only those figures. AI-proposed profile changes are validated against a whitelist with range checks (`sanitisePatch`) before use.
- **Two providers:** Anthropic Claude or Google Gemini, chosen by environment variable. The API key stays on the server.
- **Demo mode:** with no API key, the app still works using rule-based fallbacks, so a presentation never breaks.
- **Tests:** 16 unit tests checked against hand-calculated tax values (`npm test`).
- **Privacy:** the profile is stored only in the browser (localStorage). There is no database and no login.

## Architecture

```
Browser (public/)                         Server (api/ai.js → lib/ai-core.js)
 ├─ tax-engine.js  ← same file →          ├─ recomputes tax from profile (tax-engine.js)
 ├─ app.js  (UI, flows, chat)             ├─ builds grounded prompt
 └─ POST /api/ai {mode, profile, …} ──▶  ├─ calls Claude or Gemini (or demo fallback)
                                          └─ validates AI output → JSON back to UI
modes: chat · insights · update (words → profile changes) · extract (document → fields)
```

## Run locally

Requires Node.js 18+. There are no npm dependencies.

```bash
cp .env.example .env      # add ANTHROPIC_API_KEY or GEMINI_API_KEY (optional)
npm start                 # http://localhost:3000
npm test
```

## Deploy (free) on Vercel

1. Push this folder to a new GitHub repo.
2. On [vercel.com](https://vercel.com), choose **Add New → Project** and import the repo. No build settings are needed.
3. Under **Settings → Environment Variables**, add `GEMINI_API_KEY` (free tier at aistudio.google.com) **or** `ANTHROPIC_API_KEY`.
4. Deploy. The header pill shows which AI is live.

GitHub Pages alone can't run v2's AI because it has no server to hold the key safely. The app still loads there, and the AI features show "AI offline" with built-in recommendations as a fallback.

## Known simplifications
Resident individuals only. Surcharge marginal relief, set-off of the unused basic exemption against capital gains, and freelance presumptive taxation (44ADA) are not computed; the last is surfaced as a tip instead. Basic salary defaults to 40% of gross if unknown. Section names follow the familiar 1961-Act numbering, which users still recognise, although the Income-tax Act, 2025 applies from 1 April 2026. Taxly is for education and planning, not professional tax advice.

---
Built by **Yashasvi Mahajan**.
