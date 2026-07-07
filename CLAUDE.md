# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A single-file, standalone HTML application for candidate fraud risk assessment. No build step, no dependencies to install — open `Candidate_Risk_Dashboard.html` directly in a browser.

## Development

**Running the app:** Open `Candidate_Risk_Dashboard.html` in any browser. No server required.

**Testing changes:** Reload the browser tab to check visually. Automated smoke tests run via Playwright — see below.

## Linting & tests

```bash
npm install                      # install dev deps (first time)
npx playwright install chromium  # install the test browser (first time)

npm run lint             # run all linters (HTML + JS + Actions)
npm run lint:html        # HTMLHint only
npm run lint:js          # ESLint (inline <script> via eslint-plugin-html, plus tests/ + playwright.config.js)
npm run lint:actions     # actionlint only (GitHub Actions workflows)
npm test                 # Playwright smoke tests (tests/smoke.spec.js)
```

The Playwright suite drives the real HTML file over `file://` and exercises the in-page helpers (`getRiskTier`, `encodeReview`/`decodeReview`, `aggregateReviews`) plus the three UI modes. The "app boot" test doubles as a CSP-hash check: a stale inline-script hash blocks the script and the test fails.

**Pre-commit hook:** Uses the `pre-commit` framework. After `npm install`, run `pre-commit install` once to activate it. The hook runs the linters on every commit (actionlint for `.yml` files, HTMLHint + ESLint for `.html` files).

**CI:** `.github/workflows/ci.yml` runs lint + tests on every push and PR; `.github/workflows/release.yml` builds tagged releases.

Config files: `.htmlhintrc` (HTML rules), `eslint.config.mjs` (JS rules — browser globals + `React`/`ReactDOM` readonly for the HTML; Node + browser globals for tests), `playwright.config.js` (test runner).

## Architecture

The entire application lives in `Candidate_Risk_Dashboard.html` — React 18 is loaded via CDN (`cdnjs.cloudflare.com`) with SRI integrity hashes. All JavaScript is vanilla JS using `React.createElement` (no JSX, no transpilation).

### Key data structures

- `CATEGORIES` — array of scoring categories, each with `id`, `max` points, `stage`, and `levels` (radio options with fixed point values).
- `RISK_TIERS` — thresholds mapping cumulative score ranges to LOW / MODERATE / HIGH / CRITICAL risk levels.
- `EXAMPLE_SCORES` — hardcoded scores for the "Flagged Candidate" demo mode (confirmed DPRK IT worker fraud case).

### Modes

The app has three modes toggled by header buttons:
- **Example mode** — displays `EXAMPLE_SCORES` with radio inputs disabled; shows a case summary panel at the bottom.
- **Assess mode** — blank scores, editable inputs, candidate name/role fields, Reset button, and a **Copy Review Link** button that encodes the assessment as a URL-safe base64 string.
- **Panel View** — aggregates multiple reviewers' encoded links into a composite score; shows per-reviewer totals, per-category averages, and spread flags. Panel state syncs to the URL.

Score state is maintained in separate `useState` hooks (`scores` for example, `blankScores` for assess, `panelReviews` for panel) so switching modes preserves each independently.

### Components

- `GaugeRing` — SVG ring chart showing total score vs. max.
- `MiniBar` — horizontal progress bar per category.
- `RiskSummary` — shared risk banner (gauge + tier pill + action); callers supply `badge`, `right`, and children slots. Used by both the assess/example view and `PanelSummary`.
- `StageTabs` — shared stage-filter tab row (All / Prescreen / Interview / Offer / Background), used by both `App` and `PanelView`.
- `CategoryCard` — renders one category with its radio level options.
- `PanelImport` — input UI for pasting reviewer links in Panel View (accepts multi-reviewer panel URLs).
- `PanelSummary` — aggregate gauge and tier for the panel composite score (wraps `RiskSummary`).
- `PanelCategoryCard` — per-category average with spread flag in Panel View.
- `ReviewerTable` — per-reviewer score breakdown table in Panel View.
- `PanelView` — root panel component; composes the above panel pieces.
- `App` — root component; owns all state and renders header, risk summary, tier legend, category grid, and (in example mode) the case detail panel.

Shared helpers at the top of the inline script: `getRiskTier` (non-finite-safe tier lookup), `safeScore`/`safeStr` (untrusted-input validation), `barColorFor`, `reviewerLabel`, `todayISO`, `reviewToPayload`, `extractAllCodes`. Reviewer objects carry a stable `id` (from `decodeReview`) used as the React key.

## Security constraints

The CSP header (`Content-Security-Policy`) allows only `cdnjs.cloudflare.com` for scripts, with `worker-src 'none'` and `upgrade-insecure-requests`. The inline script block is allowed via a SHA-384 hash (`'sha384-...'`) rather than `'unsafe-inline'`. **If you modify the inline `<script>` block, you must recompute the hash and update the CSP meta tag.** Use: `python3 -c "import hashlib,base64,re; c=open('Candidate_Risk_Dashboard.html').read(); m=re.search(r'<script>(.+?)</script>',c,re.DOTALL); print('sha384-'+base64.b64encode(hashlib.sha384(m.group(1).encode()).digest()).decode())"`. Do not add inline `eval`, dynamic imports, or external script sources without updating the CSP. The `referrer`, cache-busting meta tags, and `Permissions-Policy` are intentional — preserve them.

URL encoding uses `TextEncoder`/`TextDecoder` (not the deprecated `escape`/`unescape`). Everything decoded from an (untrusted) review link is validated: string fields pass through `safeStr()` (type + length caps), the date through a `YYYY-MM-DD` check, and every numeric score through `safeScore()`, which rejects non-numbers / `NaN` / `Infinity` / out-of-range values back to the `-1` "not assessed" sentinel and only accepts a category's defined level values — this stops a crafted link from poisoning the panel composite. Decoded reviews are capped at `MAX_REVIEWS`. Do not bypass these validators.

No data is sent anywhere; the tool is entirely client-side with no network calls from application code.
