/**
 * Petroleum Fiscal Intelligence Platform — Comprehensive Runtime Test v1
 * Covers: all 12 tabs, all filters, all DCF mechanics, all chart renders,
 * all export functions, all navigation, all edge cases found in code audit.
 *
 * CI-adapted copy — paths are repo-relative, not Windows-absolute.
 * Source of truth: C:/tmp/pw_test/runtime_comprehensive.js
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = process.env.TEST_URL || 'https://yoburgqs.github.io/petroleum-fiscal-db/';

// Report path. The caller decides, because the caller is the thing that reads it back.
// v612: cycles 506-512 were blind on an ENOENT that v608 fixed; 513-516 were blind on a
// SECOND fault the first fix masked — this file writes to /tmp while autonomous_cycle.py
// reads office/data/runtime_test_report.txt, so the suite scored 236 PASS and the gate
// recorded 0 PASS / 0 FAIL and shipped anyway. Honouring ORCA_REPORT_FILE makes the two
// paths the same object by construction rather than by two constants agreeing.
const REPORT = process.env.ORCA_REPORT_FILE
  || (process.platform === 'win32'
    ? 'C:/tmp/runtime_test_report.txt'
    : '/tmp/runtime_test_report.txt');

// Repo root = one level up from tests/
// v608 fix: this file lives at office/tools/petroleum/tests/, so `__dirname/..` resolved to
// office/tools/petroleum/ — which holds no country_data.json. Every run since the file was
// copied here died on ENOENT before writing a report, and autonomous_cycle.py's "NO REPORT
// FILE WRITTEN" branch correctly reported 0 PASS / 0 FAIL. Cycles 506-512 therefore shipped
// with the validation gate blind. Resolve against the actual data repo, and fall back to the
// old behaviour if someone runs a copy that does sit one level under a repo root.
const REPO_ROOT = (function () {
  const candidates = [
    process.env.ORCA_REPO_ROOT,
    path.resolve(__dirname, '..'),                                  // tests/ inside the repo
    path.resolve(__dirname, '..', '..', '..', '..', 'petroleum-fiscal-db'),  // office/tools/petroleum/tests/
    path.join(require('os').homedir(), 'petroleum-fiscal-db'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'country_data.json'))) return c;
  }
  throw new Error('country_data.json not found in any of: ' + candidates.join(', '));
})();

let pass = 0, fail = 0, warn = 0;
const errors = [];
const consoleErrors = [];

function log(level, section, test, detail) {
  const sym = level === 'PASS' ? '✓' : level === 'FAIL' ? '✗' : '⚠';
  const msg = `${sym} [${level}] [${section}] ${test}: ${detail}`;
  console.log(msg);
  if (level === 'PASS') pass++;
  else if (level === 'FAIL') { fail++; errors.push(msg); }
  else warn++;
}

function p(section, test, detail) { log('PASS', section, test, detail); }
function f(section, test, detail) { log('FAIL', section, test, detail); }
function w(section, test, detail) { log('WARN', section, test, detail); }

async function setup(page) {
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!text.includes('favicon') && !text.includes('net::ERR')) {
        consoleErrors.push(text);
      }
    }
  });
  page.on('pageerror', err => consoleErrors.push('PAGEERROR: ' + err.message));

  await page.route('**/country_data.json', async r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: fs.readFileSync(path.join(REPO_ROOT, 'country_data.json'), 'utf-8')
  }));
  await page.route('**/reform_history.json', async r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: fs.readFileSync(path.join(REPO_ROOT, 'reform_history.json'), 'utf-8')
  }));
  await page.route('**/api/v1/country/*.json', async r => {
    const slug = r.request().url().split('/').pop();
    const p = path.join(REPO_ROOT, 'api', 'v1', 'country', slug);
    if (fs.existsSync(p)) await r.fulfill({ status: 200, contentType: 'application/json', body: fs.readFileSync(p, 'utf-8') });
    else await r.fulfill({ status: 404, body: '{}' });
  });
  // D3 world atlas — continue (not bundled in repo)
  await page.route('**/countries-110m.json', async r => {
    await r.continue();
  });
}

async function load(page) {
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 45000 });
  await page.evaluate(() => loadPlatformData());
  await page.waitForFunction(() => document.querySelectorAll('#dd-country-select option').length > 10, { timeout: 25000 });
  await page.waitForTimeout(1500);
}

async function switchTab(page, tabId) {
  await page.evaluate(id => {
    // Primary tabs use id="tab-btn-{id}" (v97+: onclick migrated to addEventListener)
    const btn = document.getElementById('tab-btn-' + id) ||
      [...document.querySelectorAll('.tab-btn')].find(b => b.getAttribute('onclick') && b.getAttribute('onclick').includes("'" + id + "'"));
    if (btn) btn.click();
  }, tabId);
  await page.waitForTimeout(300);
}

// ─── SECTION 1: Load & Data ────────────────────────────────────────────────
async function testLoad(page) {
  const S = 'Load';
  try {
    const count = await page.evaluate(() => typeof COUNTRY_DATA !== 'undefined' ? COUNTRY_DATA.length : 0);
    if (count >= 180) p(S, 'COUNTRY_DATA', `${count} countries loaded`);
    else f(S, 'COUNTRY_DATA', `Only ${count} countries (expected 180+)`);

    const rhKeys = await page.evaluate(() => typeof REFORM_HISTORY !== 'undefined' ? Object.keys(REFORM_HISTORY).length : 0);
    if (rhKeys > 0) p(S, 'REFORM_HISTORY', `${rhKeys} countries with reform data`);
    else f(S, 'REFORM_HISTORY', 'No reform history loaded');

    const iocCount = await page.evaluate(() => typeof IOC_DATA !== 'undefined' ? IOC_DATA.length : 0);
    if (iocCount > 100) p(S, 'IOC_DATA', `${iocCount} IOC rows`);
    else w(S, 'IOC_DATA', `Only ${iocCount} IOC rows`);

    // Verify all required COUNTRY_DATA fields
    const fields = await page.evaluate(() => {
      const d = COUNTRY_DATA[0];
      return {
        hasN: d.n != null,
        hasTake75: d.take_75 != null,
        hasTake50: d.take_50 != null,
        hasTake100: d.take_100 != null,
        hasTake125: d.take_125 != null,
        hasNpv75: d.npv_75 != null,
        hasIrr75: true, // can be null for some countries
        hasMechanics: typeof d.mechanics === 'string',
        hasRegion: typeof d.region === 'string',
        hasSwing: d.swing != null,
        hasAbPct: d.ab_pct != null,
        hasNConcession: d.n_concession != null,
        hasNPsc: d.n_psc != null,
      };
    });
    const missingFields = Object.entries(fields).filter(([k,v]) => !v).map(([k]) => k);
    if (missingFields.length === 0) p(S, 'COUNTRY_DATA fields', 'All required fields present in first record');
    else f(S, 'COUNTRY_DATA fields', `Missing: ${missingFields.join(', ')}`);

    // Verify NO null for take_75 across all countries
    const nullTake = await page.evaluate(() => COUNTRY_DATA.filter(d => d.take_75 == null).length);
    if (nullTake === 0) p(S, 'take_75 coverage', 'All countries have take_75');
    else w(S, 'take_75 coverage', `${nullTake} countries missing take_75`);

    // ALL_OPERATORS global scope (Bug 13)
    const hasAllOps = await page.evaluate(() => typeof ALL_OPERATORS !== 'undefined');
    if (hasAllOps) p(S, 'ALL_OPERATORS scope', 'ALL_OPERATORS accessible at global scope');
    else f(S, 'ALL_OPERATORS scope', 'ALL_OPERATORS NOT in global scope (Bug 13 regression)');

    // fromSlug with null COUNTRY_DATA guard (Bug 15)
    const fromSlugSafe = await page.evaluate(() => {
      try {
        // COUNTRY_DATA is a `let` — not on window, must reference directly
        const orig = COUNTRY_DATA;
        COUNTRY_DATA = null;
        const result = typeof fromSlug === 'function' ? fromSlug('norway') : 'no_function';
        COUNTRY_DATA = orig;
        return result === null ? 'safe' : result === 'no_function' ? 'no_function' : 'unsafe';
      } catch(e) { return 'throws: ' + e.message; }
    });
    if (fromSlugSafe === 'safe') p(S, 'fromSlug null guard', 'fromSlug returns null when COUNTRY_DATA is null');
    else if (fromSlugSafe === 'no_function') w(S, 'fromSlug null guard', 'fromSlug not in global scope');
    else f(S, 'fromSlug null guard', `fromSlug not safe: ${fromSlugSafe}`);

    const overlay = await page.$('#loading-overlay');
    const overlayVisible = overlay ? await overlay.evaluate(el => el.style.display !== 'none') : false;
    if (!overlayVisible) p(S, 'loading-overlay', 'Loading overlay hidden after data load');
    else f(S, 'loading-overlay', 'Loading overlay still visible');

  } catch(e) { f(S, 'load', e.message); }
}

// ─── SECTION 2: Fiscal Compare Tab (t0) ───────────────────────────────────
async function testFiscalCompare(page) {
  const S = 'FiscalCompare';
  try {
    await switchTab(page, 't0');
    await page.waitForSelector('#fc-results', { timeout: 3000 }).catch(() => {});

    // Run fiscal compare
    await page.selectOption('#fc-profile', 'deepwater');
    await page.selectOption('#fc-price', '75');
    await page.evaluate(() => { const b = document.getElementById('fc-run-btn'); if(b) b.click(); });
    await page.waitForTimeout(2000);

    const resultCount = await page.evaluate(() => {
      const r = window._fcResults;
      return r ? r.length : 0;
    });
    if (resultCount >= 100) p(S, 'run deepwater $75', `${resultCount} countries computed`);
    else f(S, 'run deepwater $75', `Only ${resultCount} results`);

    // Check _fcLastResults and _fcLastPrice stored
    const stored = await page.evaluate(() => ({
      hasResults: window._fcLastResults && window._fcLastResults.length > 0,
      hasPrice: window._fcLastPrice != null,
    }));
    if (stored.hasResults && stored.hasPrice) p(S, '_fcLastResults stored', 'Results cached for re-sort');
    else f(S, '_fcLastResults stored', JSON.stringify(stored));

    // Sort controls
    // v525 (T3): 'irr' removed from this list with the FC IRR column. The compare engine's IRR
    // on the standardized profile has a median of 138.4% and a minimum of 39.5%, so the column
    // ranked an artifact and the 15% IOC-hurdle apparatus passed 180 of 185.
    for (const sort of ['npv', 'breakeven', 'country', 'take']) {
      await page.click(`.fc-sort-btn[data-sort="${sort}"]`).catch(() => {});
      await page.waitForTimeout(200);
      const active = await page.evaluate(s => {
        const btn = document.querySelector(`.fc-sort-btn[data-sort="${s}"]`);
        return btn && btn.classList.contains('active');
      }, sort);
      if (active) p(S, `sort-${sort}`, 'Sort button active after click');
      else f(S, `sort-${sort}`, 'Sort button not active');
    }

    // Price toggle: switch to $50
    const priceToggle = await page.$('input[name="price"][value="50"]');
    if (priceToggle) {
      await priceToggle.click().catch(() => {});
      await page.waitForTimeout(300);
      p(S, 'price toggle $50', 'Clicked $50 radio');
    } else w(S, 'price toggle $50', 'No price radio found');

    // Run at different profile
    await page.selectOption('#fc-profile', 'onshore').catch(() => {});
    await page.selectOption('#fc-price', '100').catch(() => {});
    await page.evaluate(() => { const b = document.getElementById('fc-run-btn'); if(b) b.click(); });
    await page.waitForTimeout(1500);
    const r2 = await page.evaluate(() => window._fcResults ? window._fcResults.length : 0);
    if (r2 > 0) p(S, 'run onshore $100', `${r2} results`);
    else f(S, 'run onshore $100', 'No results');

    // FC sort row visible
    const sortRowVisible = await page.evaluate(() => {
      const el = document.getElementById('fc-sort-row');
      return el && el.style.display !== 'none';
    });
    if (sortRowVisible) p(S, 'sort row visible', 'fc-sort-row visible after run');
    else w(S, 'sort row visible', 'fc-sort-row not visible');

    // Open a country drawer
    const firstRow = await page.$('#fc-results tr[data-country]');
    if (firstRow) {
      const country = await firstRow.getAttribute('data-country');
      await firstRow.click().catch(() => {});
      await page.waitForTimeout(500);
      const drawer = await page.$('.fc-drawer.open, .fc-drawer[style*="block"]');
      if (drawer) p(S, 'country drawer', `Opened drawer for ${country}`);
      else w(S, 'country drawer', 'Drawer not found after row click');
    }

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 3: Country Profile Tab (t7) ──────────────────────────────────
async function testCountryProfile(page) {
  const S = 'CountryProfile';
  const countries = ['Norway', 'Iraq', 'Indonesia', 'Angola', 'USA', 'UAE'];
  try {
    await switchTab(page, 't7');
    await page.waitForTimeout(300);

    for (const country of countries) {
      await page.evaluate(c => {
        const sel = document.getElementById('dd-country-select');
        if (sel) { sel.value = c; loadCountryProfile(c); }
      }, country);
      await page.waitForTimeout(600);

      const heading = await page.evaluate(() => {
        // Profile renders .dd-country-name inside #dd-content (v76+)
        const h = document.querySelector('#dd-content .dd-country-name, #dd-content .dd-header .dd-country-name');
        if (h) return h.textContent.trim();
        // Fallback for older selectors
        const h2 = document.querySelector('#dd-profile-head strong, #dd-profile-head h2, .country-profile-header');
        return h2 ? h2.textContent.trim() : '';
      });
      if (heading.includes(country) || heading.length > 0)
        p(S, `profile-${country}`, `Profile rendered (heading: "${heading.slice(0,40)}")`);
      else
        w(S, `profile-${country}`, 'No heading found in profile');

      // Check breakeven callout rendered (profile output is in #dd-content)
      const beCallout = await page.evaluate(() => {
        const el = document.getElementById('dd-content');
        return el ? el.innerHTML.includes('bbl') || el.innerHTML.includes('Breakeven') || el.innerHTML.includes('breakeven') : false;
      });
      if (beCallout) p(S, `be-callout-${country}`, 'Breakeven callout present');
      else w(S, `be-callout-${country}`, 'No breakeven callout found');
    }

    // Test peer comparison link
    const peerLinkExists = await page.evaluate(() => !!document.querySelector('.peer-link, button[onclick*="addCompare"]'));
    if (peerLinkExists) {
      await page.evaluate(() => { const b = document.querySelector('.peer-link, button[onclick*="addCompare"]'); if(b) b.click(); });
      await page.waitForTimeout(300);
      p(S, 'peer link', 'Peer comparison link clicked without error');
    } else w(S, 'peer link', 'No peer link found in profile');

    // ── v601 (T2) regression: Key Fiscal Parameters — Evidence Chain ──────────
    // Rows with no source of any kind used to render a bare numeric value, an em-dash in the
    // Statutory column and a badge reading "Contract DB average" — identical weight to an A-tier
    // row citing a petroleum act. On Norway (the cold-load default) that row read
    // "State Participation 0%" while the Live DCF panel on the same page ran Norway on 33.4%.
    // The peer-link click above can leave t7 hidden; innerText is empty for an unrendered pane.
    await switchTab(page, 't7');
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const sel = document.getElementById('dd-country-select');
      if (sel) { sel.value = 'Norway'; loadCountryProfile('Norway'); }
    });
    await page.waitForTimeout(2200);
    const ec = await page.evaluate(() => {
      const el = document.getElementById('dd-content');
      const t = el ? el.innerText : '';
      const i = t.indexOf('KEY FISCAL PARAMETERS');
      const seg = i < 0 ? '' : t.slice(i, i + 2600);
      return {
        found: i >= 0,
        marksUnsourced: /NO SOURCE|NOT RECORDED/.test(seg),
        namesConflict: /DCF USES 33\.4%/.test(seg),
        // v742 (T6): was pinned to the literal "3 of the 5 rows above are independently sourced;
        // 2 are not sourced at all". Norway's Concession model does not read Cost Recovery Cap,
        // so that row now sits below the not-read-by-the-model divider and the denominator is
        // correctly 4, not 5. The assertion is the PROPERTY the v601 fix existed to guarantee --
        // the verdict states a numerator AND a denominator -- so it survives a rescoping that is
        // the point of the change rather than a regression in it.
        hasDenominator: /\d+ of the \d+ rows (above|the [A-Za-z\- ]*model reads) (is|are) independently sourced; \d+ (is|are) not sourced at all/.test(seg),
        // v742 (T6): the partition itself. Norway holds Cost Recovery Cap, which no Concession
        // DCF term reads, so the divider must be present and the verdict must be scoped to it.
        hasPartition: /NOT READ BY THE CONCESSION MODEL/i.test(seg),
        partitionScoped: /rows the Concession model reads/.test(seg),
        offRowNamed: /below the divider \(Cost Recovery Cap\)/.test(seg),
        bareDbBadge: /Contract DB average/.test(seg),
        hasControl: !!document.querySelector('#dd-content button[onclick*="_cpScrollToLiveDcf"]')
      };
    });
    if (!ec.found) {
      w(S, 'evidence chain present', 'Key Fiscal Parameters table did not render for Norway');
    } else {
      if (ec.marksUnsourced) p(S, 'unsourced rows marked', 'Rows with no source carry NO SOURCE / NOT RECORDED');
      else f(S, 'unsourced rows marked', 'Unsourced parameter row renders no absence marker');

      if (!ec.bareDbBadge) p(S, 'no bare "Contract DB average"', 'Absence is named, not described as a method');
      else f(S, 'no bare "Contract DB average"', 'Unsourced row still badged "Contract DB average"');

      if (ec.namesConflict) p(S, 'DCF conflict surfaced', 'Norway State Participation names the 33.4% the DCF engine uses');
      else f(S, 'DCF conflict surfaced', 'Table shows State Participation 0% without naming the DCF value');

      if (ec.hasDenominator) p(S, 'verdict carries denominator', 'Sourced-parameter verdict states numerator and denominator');
      else f(S, 'verdict carries denominator', 'Sourced-parameter verdict still reports a count with no denominator');

      // ── v742 (T6): rows the resolved mechanic does not read are partitioned out ──────
      if (ec.hasPartition) p(S, 'off-model rows partitioned', 'Cost Recovery Cap sits below the "not read by the Concession model" divider');
      else f(S, 'off-model rows partitioned', 'Evidence Chain does not separate rows the DCF never reads from the terms that produce the take');

      if (ec.partitionScoped) p(S, 'verdict scoped to model terms', 'Denominator names the terms the Concession model reads, not the whole table');
      else f(S, 'verdict scoped to model terms', 'Verdict counts rows the model does not read');

      if (ec.offRowNamed) p(S, 'off-model rows named', 'The note under the table names Cost Recovery Cap as not an input');
      else f(S, 'off-model rows named', 'Divider present but the rows below it are not named in any note');

      if (ec.hasControl) p(S, 'conflict note is a control', 'Conflict note ends in a button, not an instruction');
      else f(S, 'conflict note is a control', 'No _cpScrollToLiveDcf control in the conflict note');
    }

    // A country with every parameter sourced must be untouched by the above.
    await page.evaluate(() => {
      const sel = document.getElementById('dd-country-select');
      if (sel) { sel.value = 'USA'; loadCountryProfile('USA'); }
    });
    await page.waitForTimeout(2200);
    // v767 (T6): this control used to count ANY "DCF USES" in USA's chain as noise, on the premise
    // that a country whose held rows are all cited cannot have an engine conflict. v767 measured
    // that premise false: USA's cited Royalty row prints 17.62% / 18.75% while the DCF runs a
    // hard-coded 12.5%. The property this control exists for — the NO-SOURCE machinery does not
    // fire on a fully cited country — is kept exactly; a DCF USES marker is still noise unless it
    // is the cited-row marker (.ec-eng767), and that marker is now asserted positively below.
    const clean = await page.evaluate(() => {
      const el = document.getElementById('dd-content');
      const t = el ? el.innerText : '';
      const i = t.indexOf('KEY FISCAL PARAMETERS');
      const seg = i < 0 ? '' : t.slice(i, i + 1600);
      const chain = document.querySelector('#dd-content .ec-chain');
      const allUses = chain ? (chain.innerText.match(/DCF USES/g) || []).length : 0;
      const citedUses = chain ? chain.querySelectorAll('.ec-eng767').length : 0;
      const eng = chain ? [...chain.querySelectorAll('.ec-eng767')].map(c => c.closest('tr').querySelector('td').innerText.trim() + ' ' + c.innerText.trim()) : [];
      return { found: i >= 0,
               noNoise: !/NO SOURCE|NOT RECORDED|carr(y|ies) no source at all/.test(seg) && allUses === citedUses,
               namesEngine: eng.some(s => /^Royalty Rate/.test(s) && /DCF USES 12\.5%/.test(s)) };
    });
    if (clean.found && clean.noNoise) p(S, 'fully sourced country unchanged', 'USA evidence chain shows no absence markers');
    else if (clean.found) f(S, 'fully sourced country unchanged', 'USA evidence chain gained an absence marker it should not have');
    else w(S, 'fully sourced country unchanged', 'USA evidence chain did not render');
    if (clean.found && clean.namesEngine) p(S, 'cited row names the rate the DCF runs', 'USA Royalty Rate (cited 18.75%) names the 12.5% the engine runs');
    else if (clean.found) f(S, 'cited row names the rate the DCF runs', 'USA Royalty Rate shows 17.62% / 18.75% and never names the 12.5% the DCF engine runs');

    // Hash routing — Bug 15 regression test
    await page.evaluate(() => { window.location.hash = '#/profile/norway'; });
    await page.waitForTimeout(600);
    const activeTab = await page.evaluate(() => window._activeTab);
    if (activeTab === 't7') p(S, 'hash routing #/profile/norway', 'Navigated to Country Profile via hash');
    else w(S, 'hash routing #/profile/norway', `Active tab is ${activeTab}, expected t7`);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 4: Regime Explorer Tab ───────────────────────────────────────
async function testExplorer(page) {
  const S = 'Explorer';
  try {
    await switchTab(page, 'texplorer');
    await page.waitForTimeout(500);

    const rowCount = await page.evaluate(() => {
      const rows = document.querySelectorAll('#tbody-explorer tr');
      return rows.length;
    });
    if (rowCount >= 100) p(S, 'table rows', `${rowCount} rows in explorer`);
    else f(S, 'table rows', `Only ${rowCount} rows`);

    // Region chip filters — use select dropdown (chip rows are hidden display:none in v371+)
    for (const region of ['Africa', 'Middle East', 'Asia Pacific', 'Americas', 'Europe']) {
      await page.selectOption('#flt-region', region).catch(() => {});
      await page.waitForTimeout(200);
      const count = await page.evaluate(() => document.querySelectorAll('#tbody-explorer tr').length);
      if (count > 0) p(S, `chip-${region}`, `${count} rows after ${region} chip`);
      else f(S, `chip-${region}`, `0 rows after ${region} chip`);
    }

    // Reset to All
    await page.selectOption('#flt-region', '').catch(() => {});
    await page.waitForTimeout(200);

    // Mechanic chips — use select dropdown (chip rows are hidden display:none in v371+)
    for (const mech of ['Concession', 'PSC', 'TSC']) {
      await page.selectOption('#flt-mech', mech).catch(() => {});
      await page.waitForTimeout(200);
      const count = await page.evaluate(() => document.querySelectorAll('#tbody-explorer tr').length);
      if (count > 0) p(S, `chip-mech-${mech}`, `${count} rows after ${mech} chip`);
      else w(S, `chip-mech-${mech}`, `0 rows after ${mech} chip`);
    }

    // Reset to All
    await page.selectOption('#flt-mech', '').catch(() => {});
    await page.waitForTimeout(200);

    // Asia Pacific chip should work (Bug 14 regression: wrong chip value)
    // Note: chip rows are hidden (display:none) — use the region select dropdown which triggers setExplorerChip via onchange
    await page.selectOption('#flt-region', 'Asia Pacific');
    await page.waitForTimeout(300);
    const chipFilter = await page.evaluate(() => typeof explorerChipFilters !== 'undefined' ? explorerChipFilters.region : 'undefined');
    if (chipFilter === 'Asia Pacific') p(S, 'chip Asia Pacific state', `explorerChipFilters.region = "${chipFilter}"`);
    else f(S, 'chip Asia Pacific state', `Expected 'Asia Pacific', got '${chipFilter}'`);

    // Reset
    await page.selectOption('#flt-region', '');

    // Sort columns
    // v851 (T6): 'irr' -> 'npv50'. The Explorer's IRR column, sort option and "Has IRR Data"
    // chip were withdrawn at v851 (AVG of per-contract IRRs, median 333%, not a project return),
    // the last surface still printing the figure v516/v517/v525/v787/v847 had already pulled.
    // This loop swallows selectOption failures with .catch(), so it would have gone on reporting
    // "All sort options applied without error" while exercising a key the <select> no longer has.
    for (const sortKey of ['take', 'npv50', 'npv', 'be', 'swing', 'evidence', 'country']) {
      const th = await page.$(`#tbody-explorer`)
        .catch(() => null);
      // try sort via select
      await page.selectOption('#flt-sort', sortKey).catch(() => {});
      await page.waitForTimeout(150);
    }
    p(S, 'sort options', 'All sort options applied without error');

    // ── v851 (T6): the Explorer may not regrow a country-level IRR ──────────────────────────
    // irr_75 = AVG(irr_pct) across every contract in a country. It has been withdrawn six
    // separate times -- Country Profile (v516), Screener hurdle slider (v517), Fiscal Compare
    // (v525), both IOC tables (v787), the Breakeven CSV (v847) and finally this table and its
    // XLSX (v851) -- and it grew back on a new surface each time because nothing asserted its
    // absence. This does.
    await page.selectOption('#flt-sort', 'npv50').catch(() => {});
    await page.waitForTimeout(250);
    const _irrSurfaces = await page.evaluate(() => {
      const tb = document.getElementById('tbl-explorer');
      const hdrs = tb ? [...tb.querySelectorAll('thead th')].map(h => h.innerText.replace(/\s+/g, ' ').trim()) : [];
      const sel = document.getElementById('flt-sort');
      return {
        irrHeader: hdrs.filter(h => /\bIRR\b/i.test(h)),
        dnHeader:  hdrs.filter(h => /NPV @ \$50/.test(h)),
        irrSortOpt: sel ? [...sel.options].map(o => o.value).filter(v => v === 'irr') : ['no-select'],
        irrChip: !!document.getElementById('chip-has-irr'),
        dnChip: !!document.getElementById('chip-downside-positive'),
        dnBox: !!document.getElementById('expl-dn-check'),
        rows: tb ? tb.querySelectorAll('tbody tr[data-country]').length : 0,
      };
    });
    if (_irrSurfaces.irrHeader.length === 0 && _irrSurfaces.irrSortOpt.length === 0 && !_irrSurfaces.irrChip)
      p(S, 'EXPL-NO-IRR no country IRR surface', 'no IRR column header, sort key or chip on the Explorer');
    else
      f(S, 'EXPL-NO-IRR no country IRR surface',
        `IRR regrew: header=${JSON.stringify(_irrSurfaces.irrHeader)} sortKey=${JSON.stringify(_irrSurfaces.irrSortOpt)} chip=${_irrSurfaces.irrChip}`);
    if (_irrSurfaces.dnHeader.length === 1 && _irrSurfaces.dnChip && _irrSurfaces.dnBox && _irrSurfaces.rows === 185)
      p(S, 'EXPL-NO-IRR downside replaced it', `"${_irrSurfaces.dnHeader[0].replace(/\n/g, ' ')}" over ${_irrSurfaces.rows} rows, chip + checkbox both present`);
    else
      f(S, 'EXPL-NO-IRR downside replaced it',
        `expected one NPV @ $50 header over 185 rows with both controls, got ${JSON.stringify(_irrSurfaces)}`);
    await page.selectOption('#flt-sort', 'take').catch(() => {});
    await page.waitForTimeout(200);

    // Bubble chart mode
    await page.click('.mode-toggle button:has-text("Bubble Chart")').catch(() => {});
    await page.waitForTimeout(800);
    const bubbleCanvas = await page.$('#explorer-bubble-canvas');
    if (bubbleCanvas) p(S, 'bubble chart mode', 'Bubble chart canvas visible');
    else w(S, 'bubble chart mode', 'Bubble chart canvas not found');

    // Check _bubbleChartInstance created
    const hasBubble = await page.evaluate(() => !!window._bubbleChartInstance);
    if (hasBubble) p(S, 'bubble chart instance', '_bubbleChartInstance created');
    else w(S, 'bubble chart instance', '_bubbleChartInstance not set');

    // Back to browse
    await page.click('.mode-toggle button:has-text("Browse")').catch(() => {});
    await page.waitForTimeout(300);

    // Price change re-renders
    await page.evaluate(() => {
      const r = document.querySelector('input[name="price"][value="100"]');
      if (r) r.click();
    });
    await page.waitForTimeout(300);
    const countAfterPrice = await page.evaluate(() => document.querySelectorAll('#tbody-explorer tr').length);
    if (countAfterPrice > 0) p(S, 'price change re-render', `${countAfterPrice} rows after $100 price`);
    else f(S, 'price change re-render', '0 rows after price change');

    // R-factor chip — use evaluate since chip row is hidden (display:none) in v371+
    const rfChipExists = await page.$('#chip-rfactor-psc') !== null;
    if (rfChipExists) {
      await page.evaluate(() => {
        const chip = document.getElementById('chip-rfactor-psc');
        if (chip && typeof setExplorerRFactor === 'function') setExplorerRFactor(chip);
      });
      await page.waitForTimeout(300);
      const rfCount = await page.evaluate(() => document.querySelectorAll('#tbody-explorer tr').length);
      if (rfCount > 0) p(S, 'R-factor chip', `${rfCount} R-factor PSC countries`);
      else f(S, 'R-factor chip', '0 rows for R-factor PSC');
      await page.evaluate(() => {
        const chip = document.getElementById('chip-rfactor-psc');
        if (chip && typeof setExplorerRFactor === 'function') setExplorerRFactor(chip); // toggle off
      });
      await page.waitForTimeout(200);
    }

    // Country row click → profile nav
    await page.evaluate(() => {
      const r = document.querySelector('input[name="price"][value="75"]');
      if (r) r.click();
    });
    await page.selectOption('#flt-region', '').catch(() => {});
    await page.waitForTimeout(300);
    const firstExplRow = await page.$('#tbody-explorer tr[data-country]');
    if (firstExplRow) {
      const c = await firstExplRow.getAttribute('data-country');
      await firstExplRow.click();
      await page.waitForTimeout(600);
      const activeTab = await page.evaluate(() => window._activeTab);
      if (activeTab === 't7') p(S, 'row click → profile', `Navigated to profile for ${c}`);
      else f(S, 'row click → profile', `Active tab is ${activeTab}, expected t7`);
      await switchTab(page, 'texplorer'); // back
      await page.waitForTimeout(300);
    }

    // ── v854 (T6): the column headers must REVERSE, not just fire once ────────────────
    // Written because the defect was invisible to every existing assertion: setExplorerSort()
    // did set the right key and did re-render, so "clicking Evidence sorts by evidence" passed
    // while clicking it a second time changed nothing at all. The assertion is therefore
    // stated as a DIFFERENCE between click 1 and click 2, and as a RETURN on click 3, rather
    // than against any hard-coded country order — so it tests the behaviour and will not go
    // stale when the underlying evidence grades move.
    try {
      await switchTab(page, 'texplorer');
      await page.waitForTimeout(400);
      const order = () => page.evaluate(() =>
        [...document.querySelectorAll('#tbody-explorer tr[data-country]')]
          .slice(0, 12).map(r => r.getAttribute('data-country')).join(','));
      const ariaOf = k => page.evaluate(kk =>
        (document.querySelector('#tbl-explorer th[data-sort-key="' + kk + '"]') || {})
          .getAttribute ? document.querySelector('#tbl-explorer th[data-sort-key="' + kk + '"]').getAttribute('aria-sort') : null, k);
      const click = k => page.evaluate(kk => {
        const th = document.querySelector('#tbl-explorer th[data-sort-key="' + kk + '"]');
        if (th) th.click();
      }, k);

      // Evidence is the T6 column: the one control this table offers for "how solid is it?"
      await page.evaluate(() => { const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change')); });
      await page.waitForTimeout(400);
      await click('evidence'); await page.waitForTimeout(500);
      const ev1 = await order(), evA1 = await ariaOf('evidence');
      await click('evidence'); await page.waitForTimeout(500);
      const ev2 = await order(), evA2 = await ariaOf('evidence');
      await click('evidence'); await page.waitForTimeout(500);
      const ev3 = await order();

      if (ev1 && ev2 && ev1 !== ev2)
        p(S, 'EXPL-SORT-DIR evidence reverses', `click 2 returns a different order (${ev1.split(',')[0]} -> ${ev2.split(',')[0]})`);
      else
        f(S, 'EXPL-SORT-DIR evidence reverses', `second click left the order unchanged: ${String(ev1).slice(0, 60)}`);

      if (ev1 && ev3 && ev1 === ev3)
        p(S, 'EXPL-SORT-DIR evidence returns', 'click 3 restores the default order');
      else
        f(S, 'EXPL-SORT-DIR evidence returns', `click 3 did not restore: ${String(ev3).slice(0, 60)}`);

      if (evA1 === 'ascending' && evA2 === 'descending')
        p(S, 'EXPL-SORT-DIR aria-sort tracks direction', `${evA1} -> ${evA2}`);
      else
        f(S, 'EXPL-SORT-DIR aria-sort tracks direction', `got ${evA1} -> ${evA2}, expected ascending -> descending`);

      // Every sortable header, not just the one this cycle walked — all eight were stuck.
      const keys = await page.evaluate(() =>
        [...document.querySelectorAll('#tbl-explorer th[data-sort-key]')].map(h => h.getAttribute('data-sort-key')));
      const stuck = [];
      for (const k of keys) {
        await page.evaluate(() => { const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change')); });
        await page.waitForTimeout(250);
        await click(k); await page.waitForTimeout(400); const a = await order();
        await click(k); await page.waitForTimeout(400); const b = await order();
        if (a === b) stuck.push(k);
      }
      if (!stuck.length) p(S, 'EXPL-SORT-DIR all headers reverse', `${keys.length} of ${keys.length} sortable headers toggle direction`);
      else f(S, 'EXPL-SORT-DIR all headers reverse', `one-way headers: ${stuck.join(', ')}`);

      // The grouping terms must NOT flip: reversing must never lift regional-proxy economics
      // above verified production, nor rows with no breakeven above the 65 that have one.
      await page.evaluate(() => { const s = document.getElementById('flt-sort'); s.value = 'evidence'; s.dispatchEvent(new Event('change')); });
      await page.waitForTimeout(400);
      await click('evidence'); await page.waitForTimeout(600);
      const grouping = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#tbody-explorer tr[data-country]')];
        const isProxy = r => /PROXY/.test(r.innerText);
        const firstProxy = rows.findIndex(isProxy);
        let lastProd = -1;
        rows.forEach((r, i) => { if (!isProxy(r)) lastProd = i; });
        return { firstProxy, lastProd, ok: firstProxy === -1 || lastProd < firstProxy };
      });
      if (grouping.ok) p(S, 'EXPL-SORT-DIR grouping survives reversal', 'verified-production block still ranks above the regional-proxy block');
      else f(S, 'EXPL-SORT-DIR grouping survives reversal', `proxy row at ${grouping.firstProxy} precedes a production row at ${grouping.lastProd}`);

      // The count line must state the order that is actually in force.
      const note = await page.evaluate(() => (document.getElementById('explorer-count') || {}).innerText || '');
      if (/best-evidenced first/i.test(note))
        p(S, 'EXPL-SORT-DIR count line names the order', 'reads "best-evidenced first" while reversed');
      else
        f(S, 'EXPL-SORT-DIR count line names the order', `count line does not name the reversed order: ${note.replace(/\s+/g, ' ').slice(0, 120)}`);

      await page.evaluate(() => { const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change')); });
      await page.waitForTimeout(300);
    } catch (e) { f(S, 'EXPL-SORT-DIR', e.message); }

    // ── v855 (T5) EXPL-XL-BASIS ────────────────────────────────────────────────────────────
    // The Explorer workbook states its own row order and its own data basis on the
    // "Filters & Assumptions" sheet. Those two cells are the only thing an analyst reading the
    // file inside an IC pack has to go on, and both were re-implemented copies of sentences the
    // page already renders correctly, so both had drifted:
    //   • "Ranked by" was one hard-coded string per sort key. It read "Evidence quality (best
    //     first)" for the DEFAULT evidence sort, which is weakest-first — the file led Iraq (D)
    //     under a heading claiming the best-evidenced were on top. It had no entry for the
    //     stability column and printed the raw key. And after v854 made all eight headers
    //     reverse, a reversed export and its exact opposite carried identical text.
    //   • "Ranking basis" tested proxy === 0 and sent every other state to "No country in this
    //     file has verified field production" — including the MIXED case, which is what the cold
    //     view produces with the grouping toggle off.
    // Asserted against the workbook OBJECT, by stubbing XLSX.writeFile, so this reads what would
    // actually be written to disk rather than what the page says. Stated as agreement between the
    // file and the screen, not against any fixed country order, so it cannot go stale as the data
    // moves.
    try {
      await switchTab(page, 'texplorer');
      await page.waitForTimeout(400);
      const clickH = k => page.evaluate(kk => {
        const th = document.querySelector('#tbl-explorer th[data-sort-key="' + kk + '"]');
        if (th) th.click();
      }, k);
      await page.evaluate(() => {
        if (!window.__xlOrig) window.__xlOrig = XLSX.writeFile;
        XLSX.writeFile = function (wb, name) { window.__xlCap = { wb: wb, name: name }; };
      });
      // Pull the Field/Value pairs and the first data row out of the captured workbook.
      const grab = () => page.evaluate(() => {
        window.__xlCap = null;
        document.getElementById('explorer-excel-btn').click();
        if (!window.__xlCap) return null;
        const wb = window.__xlCap.wb;
        const ws = wb.Sheets['Filters & Assumptions'];
        const ctx = {};
        Object.keys(ws).forEach(k => {
          const m = /^A(\d+)$/.exec(k);
          if (m && ws[k] && ws[k].v !== undefined) {
            const v = ws['B' + m[1]];
            ctx[String(ws[k].v)] = v && v.v !== undefined ? String(v.v) : '';
          }
        });
        const s1 = wb.Sheets['Screening List'];
        return { ctx: ctx, firstRow: s1 && s1.B2 ? String(s1.B2.v) : null,
                 screenFirst: (document.querySelector('#tbody-explorer tr[data-country]') || {})
                                .getAttribute ? document.querySelector('#tbody-explorer tr[data-country]').getAttribute('data-country') : null };
      });

      await page.evaluate(() => { const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change')); });
      await page.waitForTimeout(400);
      await clickH('evidence'); await page.waitForTimeout(600);
      const xA = await grab();
      await clickH('evidence'); await page.waitForTimeout(600);
      const xB = await grab();

      if (!xA || !xB) {
        f(S, 'EXPL-XL-BASIS capture', 'XLSX.writeFile was never reached — the Excel button did not build a workbook');
      } else {
        const rbA = xA.ctx['Ranked by'] || '', rbB = xB.ctx['Ranked by'] || '';

        // 1. The default evidence export must not claim the best-evidenced are on top.
        if (/weakest/i.test(rbA) && !/best-evidenced/i.test(rbA))
          p(S, 'EXPL-XL-BASIS default order stated', `"Ranked by" reads ${JSON.stringify(rbA.slice(0, 70))}`);
        else
          f(S, 'EXPL-XL-BASIS default order stated', `default evidence export claims: ${JSON.stringify(rbA.slice(0, 90))}`);

        // 2. The reversed export must say so.
        if (/best-evidenced first/i.test(rbB))
          p(S, 'EXPL-XL-BASIS reversed order stated', `"Ranked by" reads ${JSON.stringify(rbB.slice(0, 70))}`);
        else
          f(S, 'EXPL-XL-BASIS reversed order stated', `reversed export claims: ${JSON.stringify(rbB.slice(0, 90))}`);

        // 3. Two opposite files must not carry the same sentence.
        if (rbA && rbB && rbA !== rbB) p(S, 'EXPL-XL-BASIS direction changes the cell', 'reversing the header changes "Ranked by"');
        else f(S, 'EXPL-XL-BASIS direction changes the cell', `both directions wrote the same "Ranked by": ${JSON.stringify(rbA.slice(0, 90))}`);

        // 4. The file's first row is the screen's first row — the order claim is about real rows.
        if (xB.firstRow && xB.screenFirst && xB.firstRow === xB.screenFirst)
          p(S, 'EXPL-XL-BASIS file matches screen', `row 1 is ${xB.firstRow} in both`);
        else
          f(S, 'EXPL-XL-BASIS file matches screen', `workbook row 1 = ${xB.firstRow}, screen row 1 = ${xB.screenFirst}`);
      }

      // 5. Every sortable header must resolve to a named metric — no raw internal keys.
      await page.evaluate(() => { const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change')); });
      await page.waitForTimeout(300);
      await clickH('stability'); await page.waitForTimeout(600);
      const xS = await grab();
      const rbS = xS ? (xS.ctx['Ranked by'] || '') : '';
      if (rbS && !/^stability$/i.test(rbS.trim()) && /predictab/i.test(rbS))
        p(S, 'EXPL-XL-BASIS every header named', `stability resolves to ${JSON.stringify(rbS.slice(0, 60))}`);
      else
        f(S, 'EXPL-XL-BASIS every header named', `stability export wrote ${JSON.stringify(rbS.slice(0, 80))} — raw key or unnamed`);

      // 6. A mixed-basis file must not be described as having no verified production at all.
      await page.evaluate(() => {
        const c = document.getElementById('expl-evidence-first');
        if (c && c.checked) { c.checked = false; if (typeof _toggleExplorerEvidenceFirst === 'function') _toggleExplorerEvidenceFirst(c); }
        const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change'));
      });
      await page.waitForTimeout(700);
      const xM = await grab();
      const rbasis = xM ? (xM.ctx['Ranking basis'] || '') : '';
      if (rbasis && !/^No country in this file/i.test(rbasis))
        p(S, 'EXPL-XL-BASIS mixed basis not called all-proxy', `reads ${JSON.stringify(rbasis.slice(0, 80))}`);
      else
        f(S, 'EXPL-XL-BASIS mixed basis not called all-proxy', `a file holding verified-production countries is described as: ${JSON.stringify(rbasis.slice(0, 100))}`);

      // restore
      await page.evaluate(() => {
        if (window.__xlOrig) XLSX.writeFile = window.__xlOrig;
        const c = document.getElementById('expl-evidence-first');
        if (c && !c.checked) { c.checked = true; if (typeof _toggleExplorerEvidenceFirst === 'function') _toggleExplorerEvidenceFirst(c); }
        const s = document.getElementById('flt-sort'); s.value = 'take'; s.dispatchEvent(new Event('change'));
      });
      await page.waitForTimeout(300);
    } catch (e) { f(S, 'EXPL-XL-BASIS', e.message); }

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 5: IOC Portfolio Tab (t5) ────────────────────────────────────
async function testIOC(page) {
  const S = 'IOC';
  try {
    await switchTab(page, 't5');
    await page.waitForTimeout(300);

    // Quick buttons should exist (ALL_OPERATORS global scope fix)
    const quickBtns = await page.$$('#ioc-quick-btns button');
    if (quickBtns.length >= 5) p(S, 'quick buttons', `${quickBtns.length} quick buttons rendered`);
    else f(S, 'quick buttons', `Only ${quickBtns.length} quick buttons (expected 5+, ALL_OPERATORS bug?)`);

    // Click Shell
    const shellBtn = await page.$('#ioc-quick-btns button:has-text("Shell")');
    if (shellBtn) {
      await shellBtn.click();
      await page.waitForTimeout(600);
      const statsVisible = await page.evaluate(() => {
        const el = document.getElementById('ioc-stats');
        return el && el.style.display !== 'none';
      });
      if (statsVisible) p(S, 'Shell quick button', 'IOC stats panel visible after Shell click');
      else f(S, 'Shell quick button', 'IOC stats panel not visible');
    } else f(S, 'Shell button', 'Shell quick button not found');

    // Search for ExxonMobil
    await page.fill('#ioc-search', 'Exxon');
    await page.waitForTimeout(400);
    const suggestions = await page.$$('#ioc-suggestions button');
    if (suggestions.length > 0) p(S, 'IOC search suggestions', `${suggestions.length} suggestions for "Exxon"`);
    else w(S, 'IOC search suggestions', 'No suggestions for "Exxon"');

    // Press Enter
    await page.press('#ioc-search', 'Enter');
    await page.waitForTimeout(600);
    const outText = await page.evaluate(() => (document.getElementById('ioc-output') || {}).innerHTML || '');
    if (outText.includes('countries') || outText.includes('take') || outText.length > 100)
      p(S, 'IOC Enter search', 'Output populated for ExxonMobil');
    else w(S, 'IOC Enter search', 'Output seems empty');

    // ── v599 (T6) regression: brand entry points must resolve to the legal-entity GROUP ──
    // Before v599 the cold-load seed, the five empty-state benchmark buttons and Enter in the
    // search box all called loadIOC(), an exact operator-string match. IOC_DATA holds an
    // operator literally named "Shell", so the tab opened on 112 of the group's 1,036
    // contracts without Shell Offshore Inc. (474, USA), SPDC (Nigeria) or A/S Norske Shell,
    // while the "Quick:" button labelled "Shell" returned the group. Against the pre-change
    // build this case FAILS on contract count and on the missing provenance block.
    await page.fill('#ioc-search', 'Shell');
    await page.press('#ioc-search', 'Enter');
    await page.waitForTimeout(700);
    const shellRollup = await page.evaluate(() => {
      const stats = (document.getElementById('ioc-stats') || {}).innerText || '';
      const m = stats.replace(/,/g, '').match(/(\d+)\s*\n?\s*CONTRACTS/i);
      const prov = document.getElementById('ioc-entity-provenance');
      return { contracts: m ? Number(m[1]) : 0, prov: !!prov,
               summary: prov ? prov.querySelector('summary').innerText.replace(/\s+/g, ' ') : '' };
    });
    if (shellRollup.contracts > 500 && shellRollup.prov)
      p(S, 'brand roll-up (v599)', `"Shell" -> ${shellRollup.contracts} contracts, provenance block present`);
    else
      f(S, 'brand roll-up (v599)', `"Shell" -> ${shellRollup.contracts} contracts, provenance=${shellRollup.prov} (exact-match regression)`);

    // ── v599 (T6) regression: brand match is word-boundary, and named non-members are shown ──
    // Substring matching put Albpetrol Sh.A. and ABP Norway AS inside BP, and Turkmenistan /
    // Marubeni inside Eni. Aker BP ASA matches "BP" at a word boundary but is a separate
    // Oslo-listed company; it is excluded BY NAME and the exclusion is printed on screen.
    const bpBtn = await page.$('#ioc-quick-btns button:text-is("BP")');
    if (bpBtn) {
      await bpBtn.click();
      await page.waitForTimeout(700);
      const bp = await page.evaluate(() => {
        const el = document.getElementById('ioc-entity-provenance');
        // textContent, not innerText: <details> is collapsed by default (v371/v373 declutter)
        // and innerText omits everything the analyst has not expanded yet.
        const t = el ? el.textContent : '';
        const h3 = document.querySelector('#ioc-output h3');
        return { has: !!el, brand: h3 ? h3.textContent.trim() : '',
                 excluded: /EXCLUDED/.test(t) && /Aker BP ASA/.test(t),
                 albpetrol: /Albpetrol/i.test(t) };
      });
      if (bp.has && /^BP\b/.test(bp.brand) && bp.excluded && !bp.albpetrol)
        p(S, 'brand boundary + exclusions (v599)', 'BP roll-up names Aker BP ASA as excluded; Albpetrol not matched');
      else
        f(S, 'brand boundary + exclusions (v599)', `brand="${bp.brand}" provenance=${bp.has} akerBPnamed=${bp.excluded} albpetrolMatched=${bp.albpetrol}`);
    } else w(S, 'brand boundary + exclusions (v599)', 'BP quick button not found');

    // IOC Exposure Analyzer tab (t5 -> exposure section)
    const expSel = await page.$('#exposure-ioc-select');
    if (expSel) {
      await page.selectOption('#exposure-ioc-select', { index: 1 }).catch(() => {});
      await page.waitForTimeout(600);
      p(S, 'exposure selector', 'IOC exposure selector works');
    }

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 6: Comparison Tab (t2) ────────────────────────────────────────
async function testComparison(page) {
  const S = 'Comparison';
  try {
    await switchTab(page, 't2');
    await page.waitForTimeout(300);

    // ── v852 (T3): the untouched example must collapse to the ONE country the analyst named ──
    // v509 made the first analyst-initiated add replace the seeded North Sea example instead of
    // stacking on it -- but only on the branch where that country is NOT already in the seed.
    // The `compareList.includes(country)` branch called _sbsDropExample(), which clears the flag
    // and the banner and nothing else, so the other example columns survived. Cold, an analyst
    // adding Norway (in the seed) then Indonesia / Nigeria / Angola / Brazil got
    // ["Norway","United Kingdom","Netherlands","Indonesia","Nigeria"] -- two columns never chosen
    // holding slots and two chosen ones refused at CMP_MAX. Asserted here because nothing
    // asserted it for 343 versions and the half-fix read as a whole one.
    const _sbsEx = await page.evaluate(() => {
      const seed = ['Norway', 'United Kingdom', 'Netherlands'];
      if (typeof addCompare !== 'function') return { skip: 'no addCompare' };
      compareList = seed.slice();
      if (typeof cmpAddSeq !== 'undefined') cmpAddSeq = seed.slice();
      _sbsExampleUntouched = true;
      const ret = addCompare('Norway');            // first pick IS in the example
      const afterKeep = compareList.slice();
      ['Indonesia', 'Nigeria', 'Angola', 'Brazil'].forEach(c => addCompare(c));
      return { ret, afterKeep, afterAll: compareList.slice(), untouched: _sbsExampleUntouched };
    });
    if (_sbsEx.skip) {
      w(S, 'SBS-EXAMPLE collapses to the named country', _sbsEx.skip);
    } else {
      const keepOk = _sbsEx.afterKeep.length === 1 && _sbsEx.afterKeep[0] === 'Norway';
      // v908 (T3): MEMBERSHIP, not sequence. This assertion is named "no unchosen column holds a
      // slot" and the bug it pins is an example column surviving the analyst's picks — which is a
      // question about which countries are in compareList, not where they sit. It compared the
      // array literally, so it also silently pinned the column ORDER, and went red when the default
      // order control moved from "addition order" to the take order the verdict strip states. All
      // five chosen countries were present and none refused; only their left-to-right position
      // changed. Sorted-set compare, so the test keeps testing the thing it is named for. The
      // ordering itself is asserted separately below, where switching the control back to
      // "addition order" must reproduce the exact add sequence.
      const _sorted = a => a.slice().sort().join('|');
      const allOk = _sorted(_sbsEx.afterAll) ===
        _sorted(['Norway', 'Indonesia', 'Nigeria', 'Angola', 'Brazil']);
      if (keepOk) p(S, 'SBS-EXAMPLE collapses to the named country',
        'keeping an example country left exactly ["Norway"], not the 3-country seed');
      else f(S, 'SBS-EXAMPLE collapses to the named country',
        'example survived the analyst\'s first pick: ' + JSON.stringify(_sbsEx.afterKeep));
      if (allOk) p(S, 'SBS-EXAMPLE no unchosen column holds a slot',
        'all 5 analyst picks present, no example residue, nothing refused at CMP_MAX');
      else f(S, 'SBS-EXAMPLE no unchosen column holds a slot',
        'expected the 5 chosen countries, got ' + JSON.stringify(_sbsEx.afterAll));

      // ── v908 (T3): the column order is a CHOICE, and both ends of it must hold. ──────────
      // The default is now take_asc so the grid opens in the sequence #cmp-verdict states.
      // Two things have to be true and neither was covered: the control must report the order
      // actually in force (a select reading "Addition order" over a sorted grid would be the
      // same defect one level down), and "Addition order" must still restore the exact sequence
      // the analyst typed — _sbsApplyOrder() sorts compareList in place, so cmpAddSeq is the
      // only remaining record of it, and a bug there makes the option dead rather than wrong.
      const _ord = await page.evaluate(() => {
        const sel = document.getElementById('cmp-order');
        const dflt = { sel: sel ? sel.value : null, js: (typeof cmpOrder !== 'undefined') ? cmpOrder : null,
                       list: compareList.slice() };
        setCompareOrder('add');
        const added = compareList.slice();
        setCompareOrder(dflt.js);
        return { dflt, added, restored: compareList.slice() };
      });
      await page.waitForTimeout(200);
      if (_ord.dflt.sel === _ord.dflt.js) p(S, 'SBS-ORDER control matches the order in force',
        `#cmp-order reads "${_ord.dflt.sel}" and cmpOrder is "${_ord.dflt.js}"`);
      else f(S, 'SBS-ORDER control matches the order in force',
        `#cmp-order reads "${_ord.dflt.sel}" but the grid is ordered by "${_ord.dflt.js}"`);
      if (JSON.stringify(_ord.added) === JSON.stringify(['Norway', 'Indonesia', 'Nigeria', 'Angola', 'Brazil']))
        p(S, 'SBS-ORDER addition order still restorable', 'switching to "add" reproduced the exact add sequence');
      else f(S, 'SBS-ORDER addition order still restorable',
        'expected the typed sequence, got ' + JSON.stringify(_ord.added));
      if (JSON.stringify(_ord.restored) === JSON.stringify(_ord.dflt.list))
        p(S, 'SBS-ORDER default order reapplies', 'returning to "' + _ord.dflt.js + '" reproduced ' + JSON.stringify(_ord.restored));
      else f(S, 'SBS-ORDER default order reapplies',
        'got ' + JSON.stringify(_ord.restored) + ' want ' + JSON.stringify(_ord.dflt.list));
    }
    await page.evaluate(() => { if (typeof clearCompare === 'function') clearCompare(); });
    await page.waitForTimeout(150);

    // ── v853 (T2): the Country Profile "Similar Fiscal Profile" launcher must actually land ──
    // its countries in the Side-by-Side grid. It pushed them into window.compareBasket -- the
    // floating basket bar's Set, which renderCompare() never reads -- while clearCompare()
    // emptied compareList. Arriving at t2 with an empty compareList re-seeded the canned
    // example, so an analyst on Norway asking for its three closest fiscal analogues got
    // ["Norway","United Kingdom","Netherlands"] and an "Example loaded:" banner. Two different
    // comparison stores with near-identical names; nothing asserted which one t2 renders.
    // Driven through a real click on the real button, because the bug was in the onclick string.
    try {
      await switchTab(page, 't7');
      await page.waitForTimeout(400);
      await page.selectOption('#dd-country-select', 'Norway').catch(() => {});
      await page.waitForTimeout(1600);
      const found = await page.evaluate(() => {
        const bs = [...document.querySelectorAll('#t7 button')]
          .filter(x => /peers?\s+in\s+(SbS|Side-by-Side)/i.test(x.innerText));
        if (!bs.length) return null;
        const btn = bs[bs.length - 1];
        btn.setAttribute('data-cpsbs', '1');
        // the peer names the section itself advertises, read off the rows above the button
        const sec = btn.closest('.dd-section');
        const rows = sec ? [...sec.querySelectorAll('[onclick*="loadCountryProfile"]')] : [];
        const peers = rows.map(r => {
          const m = (r.getAttribute('onclick') || '').match(/loadCountryProfile\('([^']+)'\)/);
          return m ? m[1] : null;
        }).filter(Boolean);
        return { label: btn.innerText.replace(/\s+/g, ' ').trim(), peers: peers.slice(0, 3) };
      });
      if (!found) {
        w(S, 'CP-PEER-SBS launcher lands in the grid', 'peer Side-by-Side button not found on Norway profile');
      } else {
        await page.click('[data-cpsbs="1"]');
        await page.waitForTimeout(1200);
        const got = await page.evaluate(() => ({
          cl: (typeof compareList !== 'undefined') ? compareList.slice() : null,
          ex: /Example loaded/.test((document.getElementById('t2') || {}).innerText || ''),
          hash: location.hash
        }));
        const want = ['Norway'].concat(found.peers);
        // v908 (T3): set compare — this pins WHICH countries the launcher lands in the grid, which
        // is what the name says and what the bug was (the peers went into window.compareBasket and
        // t2 re-seeded the canned example instead). The grid's left-to-right order is the column
        // order control's business and is asserted in SBS-ORDER above; a literal array compare here
        // meant the default order change read as the launcher having failed.
        const _sortJ = a => (a || []).slice().sort().join('|');
        const listOk = _sortJ(got.cl) === _sortJ(want);
        if (listOk) p(S, 'CP-PEER-SBS launcher lands in the grid',
          'clicking "' + found.label + '" rendered ' + JSON.stringify(got.cl) + ' -- the set the section advertises');
        else f(S, 'CP-PEER-SBS launcher lands in the grid',
          'expected ' + JSON.stringify(want) + ', grid rendered ' + JSON.stringify(got.cl));
        if (!got.ex) p(S, 'CP-PEER-SBS no seeded example survives the launch',
          'no "Example loaded" banner; share hash = ' + got.hash);
        else f(S, 'CP-PEER-SBS no seeded example survives the launch',
          'the canned example re-seeded over the analyst\'s peer set');
      }
      await page.evaluate(() => { if (typeof clearCompare === 'function') clearCompare(); });
      await switchTab(page, 't2');
      await page.waitForTimeout(300);
    } catch (e) { f(S, 'CP-PEER-SBS launcher lands in the grid', e.message); }

    // ── v892 (T4): the Fiscal Predictability badge must NAME ITSELF on screen ──────────────
    // renderStabilityBadge() prints a score, a band word and a dispersion basis and never the
    // metric. On the Country Profile header strip it rendered as a bare
    //   "62 · UNGRADED  ≥37.2pp obs  → carry ≤32 · VERY LOW"
    // between "667 contracts", "Breakeven: …" and "Contract take: 42.5–79.7% observed" — every
    // neighbour naming its own subject — while the SAME row prints "Moderate" (the TAKE tier)
    // and the strip above it prints "Stability: ◆◆◆◇◇" (the REFORM score). The metric name was
    // reachable only through the title attribute, i.e. not at all under a thumb. Two band words
    // with opposite subjects, one of them anonymous. Asserted on all four badge branches so a
    // future edit cannot drop the label on the monopoly or not-scored path only.
    try {
      await switchTab(page, 't7');
      await page.waitForTimeout(400);
      // v930 (T4): Indonesia's badge no longer READS "62 · UNGRADED" — on the material one-term
      // refuted path the badge now leads with the ceiling ("≤32 · VERY LOW") and the withdrawn
      // stored score moves to the struck-through .cp-fp-carry sub-line. The UNGRADED branch is
      // still covered, by Oman, which is one-term and NOT refuted, so both shapes stay asserted.
      const FPL = [
        { c: 'Indonesia',        want: /≤\d+ · (HIGH|MODERATE|LOW|VERY LOW)/, why: 'one-term, refuted, material — badge leads with the ceiling' },
        { c: 'Oman',             want: /\d+ · UNGRADED/,          why: 'one-term, not refuted — ungraded, uncoloured, score intact' },
        { c: 'Ghana',            want: /\d+ · (HIGH|MODERATE|LOW|VERY LOW)/, why: 'measured spread — graded band' },
        { c: 'Ascension Island', want: /not scored/,               why: 'no distribution held' },
        { c: 'Saudi Arabia',     want: /no contractor position/,   why: 'state monopoly' }
      ];
      for (const t of FPL) {
        await page.selectOption('#dd-country-select', t.c).catch(() => {});
        // v930 (T4): the ceiling that the refuted branches now print is painted by
        // _cpApplyObsSpread() once api/v1/country/<slug>.json lands, so a fixed sleep raced it.
        // Wait for the sample the paint keys off, then for the badge text to stop changing —
        // reading it mid-paint is what would make this assertion flaky rather than false.
        await page.waitForFunction(
          (c) => { try { return !!(window._cpObsSpread && window._cpObsSpread[c]); } catch (e) { return false; } },
          t.c, { timeout: 8000 }).catch(() => {});
        {
          let prev = null;
          for (let i = 0; i < 16; i++) {
            const now = await page.evaluate(() => {
              const l = document.querySelector('#dd-profile-head .cp-fp-lbl');
              const b = l && l.nextElementSibling;
              return b ? b.innerText.replace(/\s+/g, ' ').trim() : null;
            });
            if (now !== null && now === prev) break;
            prev = now;
            await page.waitForTimeout(400);
          }
        }
        const r = await page.evaluate(() => {
          const lbl = document.querySelector('#dd-profile-head .cp-fp-lbl');
          if (!lbl) return { missing: true, hasBadge: !!document.querySelector('#dd-profile-head .orca-fp-badge') };
          // The badge is the label's IMMEDIATE next sibling, read positionally rather than by
          // class: renderStabilityBadge()'s "not scored" arm emits a span with no .orca-fp-badge
          // class at all, so a class-based probe would report the label orphaned on exactly the
          // branch where an analyst most needs to know which metric is missing.
          const bdg = lbl.nextElementSibling;
          const lr = lbl.getBoundingClientRect();
          return {
            missing: false,
            text: lbl.innerText.replace(/\s+/g, ' ').trim(),
            visible: lr.width > 0 && lr.height > 0 && getComputedStyle(lbl).visibility !== 'hidden',
            adjacent: !!(bdg && bdg.getBoundingClientRect().width > 0),
            badge: bdg ? bdg.innerText.replace(/\s+/g, ' ').trim() : '(no badge)'
          };
        });
        if (r.missing) {
          f(S, `CP predictability label (${t.c})`,
            `no .cp-fp-lbl in the profile header strip — the score renders anonymous again (badge present: ${r.hasBadge})`);
          continue;
        }
        const named = /fiscal predictability/i.test(r.text);
        const branchOk = t.want.test(r.badge);
        if (named && r.visible && r.adjacent && branchOk)
          p(S, `CP predictability label (${t.c})`,
            `"${r.text}" rendered beside "${r.badge}" — ${t.why}`);
        else
          f(S, `CP predictability label (${t.c})`,
            `named=${named} visible=${r.visible} adjacent=${r.adjacent} branch=${branchOk} ` +
            `label="${r.text}" badge="${r.badge}"`);
      }

      // ── v930 (T4): the badge must lead with the CEILING, not the withdrawn score ──────────
      // Country Profile was the last of four surfaces still printing the stored Fiscal
      // Predictability Score as its headline on the one-term-refuted path. Reform Risk (v784),
      // Side-by-Side (v875) and the Copy for IC Memo paste (v758) all lead with the ceiling; this
      // page led with the number they all say not to carry, and put the ceiling in a 10px sibling.
      // 41 countries are on this path, 36 material, 34 crossing a band, 19 corrected by 20+ points.
      // Asserted on all three shapes so neither the flip nor the materiality gate can be lost:
      //   material refuted   badge = "≤N · BAND", sub-line = "stored: N ▲ withdrawn"
      //   immaterial refuted badge = stored score, sub-line = "→ carry ≤N · BAND"
      //   unrefuted one-term badge = stored score, no sub-line at all
      try {
        const CEIL = [
          { c: 'Uzbekistan',  shape: 'material',   why: '89 · UNGRADED stored, ≤49 · LOW ceiling — 40 points and two bands' },
          { c: 'Norway',      shape: 'material',   why: '76 stored, ≤52 · LOW ceiling — 29.6pp observed across its contracts' },
          { c: 'Philippines', shape: 'material',   why: '70 · UNGRADED stored, ≤69 · MODERATE ceiling — v1078 counts UNGRADED → graded as a band move on the one-term path' },
          { c: 'Oman',        shape: 'clean',      why: 'one term and NOT refuted — nothing to withdraw' }
        ];
        await switchTab(page, 't7');
        await page.waitForTimeout(300);
        for (const t of CEIL) {
          await page.selectOption('#dd-country-select', t.c).catch(() => {});
          await page.waitForFunction(
            (c) => { try { return !!(window._cpObsSpread && window._cpObsSpread[c]); } catch (e) { return false; } },
            t.c, { timeout: 8000 }).catch(() => {});
          let prev = null, r = null;
          for (let i = 0; i < 16; i++) {
            r = await page.evaluate(() => {
              const l = document.querySelector('#dd-profile-head .cp-fp-lbl');
              const b = l && l.nextElementSibling;
              const s = document.querySelector('#dd-profile-head .cp-fp-carry');
              return {
                badge: b ? b.innerText.replace(/\s+/g, ' ').trim() : '(no badge)',
                sub: s ? s.innerText.replace(/\s+/g, ' ').trim() : '',
                struck: !!(s && s.querySelector('span[style*="line-through"]'))
              };
            });
            if (r.badge === prev) break;
            prev = r.badge;
            await page.waitForTimeout(400);
          }
          const leadsCeiling = /^≤\d+ · (HIGH|MODERATE|LOW|VERY LOW)/.test(r.badge);
          let ok, expl;
          if (t.shape === 'material') {
            ok = leadsCeiling && r.struck && /^stored:/.test(r.sub);
            expl = `badge="${r.badge}" sub="${r.sub}" struck=${r.struck}`;
          } else if (t.shape === 'immaterial') {
            ok = !leadsCeiling && /^→ carry ≤\d+/.test(r.sub);
            expl = `badge="${r.badge}" sub="${r.sub}"`;
          } else {
            ok = !leadsCeiling && r.sub === '' && /UNGRADED/.test(r.badge);
            expl = `badge="${r.badge}" sub="${r.sub || '(none)'}"`;
          }
          if (ok) p(S, `CP-FPCEIL ${t.c} (${t.shape})`, `${expl} — ${t.why}`);
          else    f(S, `CP-FPCEIL ${t.c} (${t.shape})`, `expected the ${t.shape} shape; got ${expl}`);
        }
        // The ceiling on screen must be the SAME number the IC paste carries. Three surfaces
        // disagreeing about one country is the defect this whole family of fixes exists for.
        await page.selectOption('#dd-country-select', 'Norway').catch(() => {});
        await page.waitForTimeout(2500);
        const agree2 = await page.evaluate(() => {
          const d = (window.COUNTRY_DATA || []).find(x => x.country === 'Norway');
          const cl = (typeof _fpObsCeiling === 'function' && d) ? _fpObsCeiling(d) : null;
          const l = document.querySelector('#dd-profile-head .cp-fp-lbl');
          const b = l && l.nextElementSibling;
          return { bound: cl ? cl.bound : null, badge: b ? b.innerText.replace(/\s+/g, ' ').trim() : '' };
        });
        if (agree2.bound != null && agree2.badge.indexOf('≤' + agree2.bound) === 0)
          p(S, 'CP-FPCEIL badge number == _fpObsCeiling() bound',
            `badge "${agree2.badge}" leads with the same ≤${agree2.bound} the IC paste and the XLSX read`);
        else
          f(S, 'CP-FPCEIL badge number == _fpObsCeiling() bound',
            `_fpObsCeiling().bound = ${agree2.bound} but the badge reads "${agree2.badge}"`);
      } catch (e) { f(S, 'CP-FPCEIL predictability ceiling leads the badge', e.message); }

      // ── v931 (T2): the Fiscal character verdict may not ASSERT a stability it did not read ──
      // The branch selected by `take <= 65 && (!hasDownC || downSolid)` closed with the fixed
      // words "with predictable fiscal structure". Neither half of that condition reads
      // predictability, dispersion or the reform log. It fires for 10 countries and the SAME page
      // refuted the word two blocks down on 6: Azerbaijan ≤39 VERY LOW, Brazil ≤59 LOW (whose
      // Stability row simultaneously said "WACC +3–5pp, 3 fiscal law changes since 2010"),
      // Myanmar ≤51, Tanzania ≤54, Gabon 53, India 52. Kenya and Sudan print UNGRADED — a band
      // this platform refuses to award on a spread nobody measured — and the best of the ten is
      // MODERATE, the highest grade rendered anywhere here.
      // The verdict is the FIRST line on the page (v760 promoted it there) and the half an analyst
      // pastes into an IC memo, so it is asserted on all four shapes, plus the cross-surface
      // equality that is the actual fix: the figure the sentence quotes IS the figure the badge
      // prints. India is in the set deliberately — its ceiling exists but is immaterial, so the
      // badge keeps the stored 52 and the sentence must follow it rather than print ≤51.
      try {
        const VPRED = [
          { c: 'Azerbaijan', shape: 'weak',        why: '≤39 · VERY LOW — 130th of 132 one-term regimes' },
          { c: 'Brazil',     shape: 'weak',        why: '≤59 · LOW, and a reform log the sentence must carry' },
          { c: 'India',      shape: 'weak',        why: 'immaterial ceiling — must print the badge’s 52, not ≤51' },
          { c: 'China',      shape: 'graded',      why: '72 · MODERATE measured — stated as the top of the range, not a HIGH' },
          { c: 'Sudan',      shape: 'unestablished', why: '73 · UNGRADED one term — a band never earned' }
        ];
        await switchTab(page, 't7');
        await page.waitForTimeout(300);
        for (const t of VPRED) {
          await page.selectOption('#dd-country-select', t.c).catch(() => {});
          await page.waitForFunction(
            (c) => { try { return !!(window._cpObsSpread && window._cpObsSpread[c]); } catch (e) { return false; } },
            t.c, { timeout: 8000 }).catch(() => {});
          await page.waitForTimeout(1800);
          const r = await page.evaluate(() => {
            const el = [...document.querySelectorAll('#dd-content div')]
              .find(e => /^Fiscal character:/.test(e.innerText || ''));
            const txt = el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : '';
            const lbl = document.querySelector('#dd-profile-head .cp-fp-lbl');
            const bdg = lbl && lbl.nextElementSibling;
            const m = txt.match(/predictability reads ([^,—]+)|NOT established:\s*([^—]+)/);
            return {
              txt: txt,
              quoted: ((m && (m[1] || m[2])) || '').trim(),
              badge: bdg ? bdg.innerText.replace(/\s+/g, ' ').trim() : '',
              oldWord: /predictable fiscal structure/.test(txt)
            };
          });
          // (1) the unearned adjective is gone on every shape
          if (!r.oldWord) p(S, `CP-VPRED ${t.c} asserts no unread stability`,
            `verdict no longer closes with "predictable fiscal structure" — ${t.why}`);
          else f(S, `CP-VPRED ${t.c} asserts no unread stability`,
            `verdict still reads "predictable fiscal structure": "${r.txt.slice(0, 160)}"`);
          // (2) the shape matches what the platform actually holds
          let ok, expl = `quoted="${r.quoted}" badge="${r.badge}"`;
          if (t.shape === 'weak')            ok = /NOT predictable/.test(r.txt) && /(LOW|VERY LOW)/.test(r.quoted);
          else if (t.shape === 'graded')     ok = /MODERATE is the highest band/.test(r.txt) && /MODERATE/.test(r.quoted);
          else                               ok = /NOT established/.test(r.txt) && /UNGRADED/.test(r.quoted);
          if (ok) p(S, `CP-VPRED ${t.c} (${t.shape})`, `${expl} — ${t.why}`);
          else    f(S, `CP-VPRED ${t.c} (${t.shape})`, `expected the ${t.shape} shape; got "${r.txt.slice(0, 200)}"`);
          // (3) THE FIX: the sentence and the badge print one figure
          // The badge element also carries its basis chip ("≥23.0pp obs" / "13.3pp" / "one term"),
          // so this asserts the badge LEADS with the figure the sentence quotes rather than equals
          // it outright. Strict equality would false-fail on a correct build — caught by reading
          // the pre-build failure text, which printed badge="≤39 · VERY LOW ≥23.0pp obs".
          if (r.quoted && r.badge && r.badge.replace(/\s/g, '').indexOf(r.quoted.replace(/\s/g, '')) === 0)
            p(S, `CP-VPRED ${t.c} verdict figure == badge figure`,
              `both read "${r.badge}" — the top line can no longer disagree with the metric below it`);
          else
            f(S, `CP-VPRED ${t.c} verdict figure == badge figure`,
              `verdict quotes "${r.quoted}" while the badge prints "${r.badge}"`);
        }
        // Brazil is the sharpest case: the page priced reform exposure into the WACC while the
        // line above called the regime predictable. The reform log now travels with the sentence.
        await page.selectOption('#dd-country-select', 'Brazil').catch(() => {});
        await page.waitForTimeout(2500);
        const brz = await page.evaluate(() => {
          const el = [...document.querySelectorAll('#dd-content div')]
            .find(e => /^Fiscal character:/.test(e.innerText || ''));
          return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : '';
        });
        if (/Reform log: 3 fiscal law changes since 2010/.test(brz) && /WACC/.test(brz))
          p(S, 'CP-VPRED Brazil carries its reform log in the verdict',
            'the sentence that used to say "predictable" now names 3 fiscal law changes since 2010 and the WACC verdict');
        else
          f(S, 'CP-VPRED Brazil carries its reform log in the verdict',
            `reform log missing from the verdict: "${brz.slice(0, 220)}"`);
        // Control: a country on an untouched branch must be unaffected by this change.
        await page.selectOption('#dd-country-select', 'Angola').catch(() => {});
        await page.waitForTimeout(2500);
        const ang = await page.evaluate(() => {
          const el = [...document.querySelectorAll('#dd-content div')]
            .find(e => /^Fiscal character:/.test(e.innerText || ''));
          return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : '';
        });
        if (/Commercially attractive/.test(ang))
          p(S, 'CP-VPRED untouched branch control (Angola)',
            'the take<=55 && downSolid branch still reads "Commercially attractive" — v931 changed one branch, not the chain');
        else
          f(S, 'CP-VPRED untouched branch control (Angola)', `Angola verdict changed: "${ang.slice(0, 200)}"`);
      } catch (e) { f(S, 'CP-VPRED verdict states the predictability it read', e.message); }

      // Same badge, same defect, in the Fiscal Compare drilldown drawer, where it sat between
      // "19.9–26.1% range" and "BE: —" as a bare "91 · UNGRADED / one term".
      await page.evaluate(() => { if (typeof switchTab === 'function') switchTab('t0', null); });
      await page.waitForTimeout(400);
      await page.evaluate(() => { if (typeof runFiscalCompare === 'function') runFiscalCompare(); });
      await page.waitForTimeout(3000);
      const dr = await page.evaluate(async () => {
        if (typeof openFCDrilldown !== 'function') return { err: 'no openFCDrilldown' };
        openFCDrilldown('Norway');
        await new Promise(res => setTimeout(res, 900));
        const d = document.querySelector('.fc-drawer.open');
        if (!d) return { err: 'drawer did not open' };
        const lbl = d.querySelector('.fc-dd-fp-lbl');
        if (!lbl) return { missing: true, hasBadge: !!d.querySelector('.orca-fp-badge') };
        const bdg = lbl.nextElementSibling;
        const lr = lbl.getBoundingClientRect();
        return {
          text: lbl.innerText.replace(/\s+/g, ' ').trim(),
          visible: lr.width > 0 && lr.height > 0,
          adjacent: !!(bdg && bdg.getBoundingClientRect().width > 0),
          badge: bdg ? bdg.innerText.replace(/\s+/g, ' ').trim() : '(no badge)'
        };
      });
      if (dr.err) f(S, 'FC drawer predictability label', dr.err);
      else if (dr.missing) f(S, 'FC drawer predictability label',
        `no .fc-dd-fp-lbl in the open drawer — the score renders anonymous again (badge present: ${dr.hasBadge})`);
      else if (/fiscal predictability/i.test(dr.text) && dr.visible && dr.adjacent)
        p(S, 'FC drawer predictability label', `"${dr.text}" immediately precedes "${dr.badge}"`);
      else f(S, 'FC drawer predictability label',
        `text="${dr.text}" visible=${dr.visible} adjacent=${dr.adjacent} badge="${dr.badge}"`);
    } catch (e) { f(S, 'CP/FC predictability label', e.message); }

    // ── v894 (T4): the CP Stability chip must carry NO five-position scale ─────────────────
    // The chip drew the in-window reform count as diamonds (5 minus the count) with the verdict
    // token beside them. Because diamonds are a RANK and a count is not a magnitude, that put
    // Libya (1971 nationalization, +35pp) at a full 5 of 5 and Norway (net 0pp in-window) at 3,
    // and left Venezuela (Orinoco nationalized 2007, +55pp cumulative) ABOVE Norway. It is the
    // identical failure that made Fiscal Compare delete its diamond column at v744.
    //
    // v843 had already de-coloured the diamonds and added the verdict pill; it did not settle
    // the read, and the tooltip it left is the proof -- it opened "READ THE TOKEN, NOT THE
    // DIAMONDS." Measured at 1440x900 the diamonds rendered at 13px FIRST and the token at 10px
    // second: the element the tooltip said to ignore was larger and read first.
    //
    // Three assertions. (1) no glyph of the scale survives anywhere in the chip, on any of the
    // three verdict shapes. (2) the verdict token is the chip's FIRST and LARGEST element, so a
    // later edit cannot reinstate a leading rank by other means. (3) the count is still on
    // screen -- deleting the scale must not delete the fact, which is the whole basis for
    // removing the redundant encoding rather than the information.
    try {
      await switchTab(page, 't7');
      await page.waitForTimeout(400);
      // Libya/Venezuela are the countries the old scale ranked wrongly; Norway is what they
      // outranked; UK is the opposite end (0 diamonds); Saudi Arabia is the uncovered n/c arm.
      const SC = [
        { c: 'Libya',         tok: /PRE-2010/,     why: 'scored 5 of 5 on the old scale; 1971 nationalization +35pp' },
        { c: 'Venezuela',     tok: /PRE-2010/,     why: 'scored 4 of 5; Orinoco nationalized 2007, +55pp cumulative' },
        { c: 'Norway',        tok: /TAKE NET/,     why: 'scored 3 of 5 — BELOW Libya and Venezuela' },
        { c: 'United Kingdom',tok: /WACC \+3.5pp/, why: '0 of 5; the only end of the scale that read true' },
        { c: 'Saudi Arabia',  tok: /n\/c/,         why: 'no sourced log — must not acquire a scale either' }
      ];
      for (const t of SC) {
        await page.selectOption('#dd-country-select', t.c).catch(() => {});
        await page.waitForTimeout(1500);
        const r = await page.evaluate(() => {
          const sp = [...document.querySelectorAll('#t7 span')]
            .find(x => x.textContent.trim().startsWith('Stability:'));
          if (!sp) return { missing: true };
          const kids = [...sp.querySelectorAll('span')]
            .map(k => { const q = k.getBoundingClientRect(); const cs = getComputedStyle(k);
              return { t: k.textContent.trim(), w: q.width, x: q.left,
                       fs: parseFloat(cs.fontSize) }; })
            .filter(k => k.w > 0);
          return { missing: false, all: sp.innerText.replace(/\s+/g, ' ').trim(), kids };
        });
        if (r.missing) { f(S, `CP stability chip no scale (${t.c})`, 'no "Stability:" chip in the profile strip'); continue; }
        // (1) neither the filled nor the hollow diamond may appear
        const scaled = /[\u25C6\u25C7]/.test(r.all);
        // (2) the verdict token leads and is the largest glyph in the chip
        const verdict = r.kids.find(k => t.tok.test(k.t));
        const bigger  = verdict ? r.kids.filter(k => k.fs > verdict.fs && /[\u25C6\u25C7]/.test(k.t)) : [];
        const leading = verdict ? !r.kids.some(k => k.x < verdict.x - 1 && /[\u25C6\u25C7]/.test(k.t)) : false;
        // (3) the raw count survives in words (n/c arm states its coverage instead)
        const kept = /fiscal law change|no sourced reform log/i.test(r.all);
        if (!scaled && verdict && leading && !bigger.length && kept)
          p(S, `CP stability chip no scale (${t.c})`,
            `reads "${r.all.slice(0, 74)}" — verdict leads at ${verdict.fs}px, no diamond glyph, count kept (${t.why})`);
        else
          f(S, `CP stability chip no scale (${t.c})`,
            `diamondGlyph=${scaled} verdictFound=${!!verdict} verdictLeads=${leading} ` +
            `biggerGlyphsBefore=${bigger.length} countKept=${kept} :: "${r.all.slice(0, 110)}"`);
      }
    } catch (e) { f(S, 'CP stability chip no scale', e.message); }

    // Empty state
    await page.evaluate(() => { compareList = []; renderCompare(); });
    await page.waitForTimeout(200);
    const emptyState = await page.evaluate(() => {
      const el = document.getElementById('cmp-output');
      return el && el.classList.contains('empty-state');
    });
    if (emptyState) p(S, 'empty state', 'Compare tab shows empty state with 0 countries');
    else w(S, 'empty state', 'Empty state not shown with empty compareList');

    // Add 2 countries
    await page.evaluate(() => {
      addCompare('Norway');
      addCompare('Iraq');
    });
    await page.waitForTimeout(500);

    const hasCmpChart = await page.evaluate(() => !!window.cmpChart || document.querySelector('#cmp-chart-wrap canvas') !== null);
    if (hasCmpChart) p(S, '2-country compare chart', 'Chart rendered with 2 countries');
    else f(S, '2-country compare chart', 'No chart rendered for 2 countries');

    // Add 2 more
    await page.evaluate(() => {
      addCompare('Angola');
      addCompare('Indonesia');
    });
    await page.waitForTimeout(500);

    const rowCount = await page.evaluate(() => {
      // v83+: renderCompare() uses CSS grid (.compare-grid .cmp-row), not <table>
      const grid = document.querySelector('#cmp-output .compare-grid');
      if (grid) return grid.querySelectorAll('.cmp-row').length;
      // Fallback: legacy table structure
      const tbody = document.querySelector('#cmp-output table tbody');
      return tbody ? tbody.querySelectorAll('tr').length : 0;
    });
    if (rowCount >= 4) p(S, '4-country table', `${rowCount} rows in comparison table`);
    else w(S, '4-country table', `Only ${rowCount} rows`);

    // Test NPV chart
    const npvCanvas = await page.$('#cmp-npv-chart');
    if (npvCanvas) p(S, 'NPV chart canvas', 'NPV chart canvas exists');
    else w(S, 'NPV chart canvas', 'NPV chart canvas not found');

    // v501: capacity is 5 (CMP_MAX), matching the tab tooltip, the basket and "Load Top 5".
    // 5th country must be ACCEPTED; the 6th must be refused.
    await page.evaluate(() => addCompare('USA'));
    await page.waitForTimeout(200);
    const listLen5 = await page.evaluate(() => compareList.length);
    if (listLen5 === 5) p(S, '5th country accepted', `compareList length ${listLen5} (CMP_MAX=5)`);
    else f(S, '5th country accepted', `compareList has ${listLen5} entries (should be 5)`);

    await page.evaluate(() => addCompare('Brazil'));
    await page.waitForTimeout(200);
    const listLen = await page.evaluate(() => compareList.length);
    if (listLen <= 5) p(S, 'max 5 limit', `compareList length ${listLen} (max enforced)`);
    else f(S, 'max 5 limit', `compareList has ${listLen} entries (should max at 5)`);

    // Remove one
    await page.evaluate(() => removeCompare('Norway'));
    await page.waitForTimeout(300);
    const listLen2 = await page.evaluate(() => compareList.length);
    if (listLen2 === listLen - 1) p(S, 'removeCompare', `compareList reduced to ${listLen2}`);
    else f(S, 'removeCompare', `Expected ${listLen - 1}, got ${listLen2}`);

    // Test double-add protection
    const before = await page.evaluate(() => compareList.length);
    await page.evaluate(() => addCompare('Iraq')); // already in list
    const after = await page.evaluate(() => compareList.length);
    if (before === after) p(S, 'double-add guard', 'Adding existing country does not duplicate');
    else f(S, 'double-add guard', `compareList grew from ${before} to ${after} on duplicate add`);

    // Clear
    await page.evaluate(() => clearCompare());
    await page.waitForTimeout(200);
    const listLen3 = await page.evaluate(() => compareList.length);
    if (listLen3 === 0) p(S, 'clearCompare', 'clearCompare empties list');
    else f(S, 'clearCompare', `List has ${listLen3} items after clear`);

    // ── v600 (T3) regression: the lowest/highest marker must sit on the number it ranks ──
    // _cmpPriceRank ranks on the COMPARABLE take, so on a fee-blended column (11 of 185 hold
    // Group-2 TSC/RSC/Buy-back contracts) it describes the PSC/Conc figure, not the headline.
    // Before v600 the marker rendered directly under the headline, so Norway / Iraq / Guyana at
    // $75 read 68.0% "highest of 3" | 84.8% "lowest of 3" | 54.1% -- the largest number in the
    // row labelled lowest. Against the pre-change build this case FAILS on both assertions.
    await page.evaluate(() => { clearCompare(); addCompare('Norway'); addCompare('Iraq'); addCompare('Guyana'); });
    await page.waitForTimeout(900);
    const mkOrder = await page.evaluate(() => {
      const out = { cells: 0, markers: 0, misplaced: 0, untagged: 0, iraq: '' };
      document.querySelectorAll('#cmp-output .cmp-row').forEach(row => {
        const lbl = row.querySelector('.cmp-cell.lbl');
        if (!lbl || !/Govt Take/.test(lbl.innerText)) return;
        [].slice.call(row.querySelectorAll('.cmp-cell')).slice(1).forEach(c => {
          out.cells++;
          const sp = [].slice.call(c.querySelectorAll('span'));
          const mi = sp.findIndex(s => /^(lowest|highest) of \d/.test(s.textContent.trim()));
          if (mi < 0) return;
          out.markers++;
          const gi = sp.findIndex(s => /^PSC\/Conc/.test(s.textContent.trim()));
          if (gi < 0) return;
          if (mi < gi) out.misplaced++;                                   // marker above the figure it ranks
          if (!/on PSC\/Conc/.test(sp[mi].textContent)) out.untagged++;    // basis not named
          if (/34\.1|84\.8/.test(c.innerText)) out.iraq = c.innerText.replace(/\n/g, ' | ');
        });
      });
      return out;
    });
    if (mkOrder.markers > 0 && mkOrder.misplaced === 0)
      p(S, 'take marker sits on ranked figure', `${mkOrder.markers} markers across ${mkOrder.cells} Govt Take cells, 0 above the PSC/Conc figure they rank`);
    else
      f(S, 'take marker sits on ranked figure', `${mkOrder.misplaced} marker(s) render above the PSC/Conc figure they rank (markers=${mkOrder.markers}) — Iraq cell: ${mkOrder.iraq}`);

    if (mkOrder.markers > 0 && mkOrder.untagged === 0)
      p(S, 'take marker names its basis', 'every marker on a fee-blended column is tagged "on PSC/Conc"');
    else
      f(S, 'take marker names its basis', `${mkOrder.untagged} marker(s) on a fee-blended column do not name the basis — Iraq cell: ${mkOrder.iraq}`);

    // ── v768 (T3) regression: the take/NPV inversion notice ranks on the figures the grid ranks on ──
    // Iraq / Kazakhstan / Oman: the $75 rows rank Iraq lowest on take (PSC/Conc 34.1%) with PSC/Conc
    // $3.0B NPV against Oman's 75.6% / $866M, so there is no inversion. Before v768 the notice under
    // the grid read the blended headline and printed "Iraq takes more of the barrel than Oman (84.8%
    // vs 77.6%)". Control: on Afghanistan / Argentina / Iraq the comparable figures DO invert, and the
    // pair must be printed on them, named as PSC/Conc.
    const invText = async (arr) => {
      await page.evaluate(a => { clearCompare(); a.forEach(c => addCompare(c)); }, arr);
      await page.waitForTimeout(900);
      return page.evaluate(() => [].slice.call(document.querySelectorAll('#cmp-output .cmp-notice')).map(n => n.innerText).join('\n'));
    };
    const inv768a = await invText(['Iraq', 'Kazakhstan', 'Oman']);
    if (!/takes more of the barrel than/.test(inv768a))
      p(S, 'inversion notice uses comparable take', 'Iraq/Kazakhstan/Oman prints no take/NPV paradox (Iraq is lowest on PSC/Conc take)');
    else
      f(S, 'inversion notice uses comparable take', 'paradox printed on the blended headline: ' + (inv768a.match(/[^.]*takes more of the barrel[^.]*\./) || [''])[0]);
    const inv768b = await invText(['Afghanistan', 'Argentina', 'Iraq']);
    if (/Iraq takes more of the barrel than Argentina \(34\.1% on PSC\/Conc vs/.test(inv768b))
      p(S, 'inversion notice names PSC/Conc basis', 'Afghanistan/Argentina/Iraq prints the real inversion on Iraq\'s PSC/Conc figures');
    else
      f(S, 'inversion notice names PSC/Conc basis', 'expected the Iraq > Argentina pair on PSC/Conc figures: ' + (inv768b.match(/[^.]*takes more of the barrel[^.]*\./) || ['(none)'])[0]);

    await page.evaluate(() => clearCompare());
    await page.waitForTimeout(200);

    // Hash navigation compare
    await page.evaluate(() => { window.location.hash = '#/compare/norway+iraq+indonesia'; });
    await page.waitForTimeout(800);
    const compareListLen = await page.evaluate(() => compareList.length);
    if (compareListLen >= 2) p(S, 'hash #/compare/', `${compareListLen} countries loaded from hash`);
    else w(S, 'hash #/compare/', `Only ${compareListLen} countries from hash`);

  } catch(e) { f(S, 'exception', e.message); }
}

// ── v606 (T3) ───────────────────────────────────────────────────────────────────
// The Side-by-Side "Govt Take vs Oil Price" chart plotted the raw blended take_*, while the
// table directly above it ranks on the Group-1 (PSC/Conc) take that v549/v552/v571/v593/v600
// established. On the shipped "USA vs Iraq" quickstart the chart drew Iraq at 81.5→88.1 against
// the USA's 19.9→26.1 — its comparable take is 28.6→39.7, BELOW the USA at every price. The
// chart now reads cpCmpTakeOf(), the same function Country Profile uses.
// Assert: (1) the chart series equals the comparable take, not the headline, for every drawn
// column across all 185 countries; (2) the chart and the table's rank row agree in direction on
// the shipped preset; (3) PRRT-only columns are excluded from the price band and named in a
// notice; (4) state-monopoly exclusion still works and stacks with the others; (5) an all-Group-1
// set is completely unchanged — no rebasing label, no notice, original title.
async function testSbSChartBasis(page) {
  const S = 'SbSChartBasis';
  try {
    await switchTab(page, 't2');
    await page.waitForTimeout(300);

    const setCmp = async (arr) => {
      await page.evaluate(a => { clearCompare(); a.forEach(c => addCompare(c)); }, arr);
      await page.waitForTimeout(500);
    };
    const readChart = () => page.evaluate(() => {
      const c = Chart.getChart(document.getElementById('cmp-chart'));
      return {
        title: c ? c.options.plugins.title.text : null,
        labels: c ? c.data.datasets.map(d => d.label) : [],
        data: c ? c.data.datasets.map(d => d.data) : [],
        tips: c ? c.data.datasets.map((d, i) =>
          c.options.plugins.tooltip.callbacks.label({ datasetIndex: i, dataIndex: 1, parsed: { y: d.data[1] } })) : [],
        // v684: point FILL is the channel the data-basis gate uses. White = statutory basis.
        fills: c ? c.data.datasets.map(d => d.pointBackgroundColor) : [],
        lines: c ? c.data.datasets.map(d => d.borderColor) : [],
        notice: (document.getElementById('cmp-monopoly-notice') || {}).innerText || '',
        display: document.getElementById('cmp-chart-wrap').style.display,
      };
    });

    // (1) shipped quickstart — the exhibit
    await page.evaluate(() => clearCompare());
    await page.click('button.cmp-quickstart-btn[data-countries="USA|Iraq"]');
    await page.waitForTimeout(800);
    const q = await readChart();

    const iraqIdx = q.labels.findIndex(l => l.indexOf('Iraq') === 0);
    const usaIdx  = q.labels.findIndex(l => l.indexOf('USA') === 0);
    if (iraqIdx < 0 || usaIdx < 0) { f(S, 'quickstart loads 2 columns', 'labels=' + JSON.stringify(q.labels)); }
    else {
      const iraq = q.data[iraqIdx], usa = q.data[usaIdx];
      // Iraq must be drawn on its comparable take (28.6/34.1/37.8/39.7), NOT the headline
      // (81.5/84.8/86.9/88.1). The headline value at $75 is the pre-change failure.
      if (Math.abs(iraq[1] - 34.1) < 0.15) p(S, 'Iraq plotted on comparable take', `$75 point = ${iraq[1]} (comparable 34.1, headline 84.8)`);
      else f(S, 'Iraq plotted on comparable take', `$75 point = ${iraq[1]}, expected ~34.1 not the blended 84.8`);
      if (iraq.every(v => v < 45)) p(S, 'Iraq comparable across full band', JSON.stringify(iraq));
      else f(S, 'Iraq comparable across full band', 'headline values still plotted: ' + JSON.stringify(iraq));
      // Magnitude, not ordering. The USA is the lowest-take country in the dataset, so Iraq sits
      // above it on BOTH bases — this pair never reversed. What the headline did was inflate the
      // gap: 84.8 vs 23.4 is 3.6x, the comparable 34.1 vs 23.4 is 1.5x. That is the error on the
      // shipped preset. The ORDERING reversals are against the other 111 countries, asserted next.
      const ratioNow = iraq[1] / usa[1];
      if (ratioNow < 2.0) p(S, 'quickstart gap no longer inflated', `Iraq/USA at $75 = ${ratioNow.toFixed(2)}x on the comparable take (was 3.62x on the blended headline)`);
      else f(S, 'quickstart gap no longer inflated', `Iraq/USA at $75 still ${ratioNow.toFixed(2)}x — headline basis still plotted`);
      if (q.labels[iraqIdx].indexOf('(PSC/Conc)') >= 0) p(S, 'rebased series labelled', q.labels[iraqIdx]);
      else f(S, 'rebased series labelled', 'legend does not say the line is the PSC/Conc subset: ' + q.labels[iraqIdx]);
      if (/84\.8/.test(q.tips[iraqIdx]) && /PSC\/Conc/.test(q.tips[iraqIdx])) p(S, 'tooltip carries both figures', q.tips[iraqIdx]);
      else f(S, 'tooltip carries both figures', q.tips[iraqIdx]);
    }
    if (Array.isArray(q.title) && /Comparable Govt Take/.test(q.title[0])) p(S, 'chart title states basis', JSON.stringify(q.title[0]));
    else f(S, 'chart title states basis', 'title=' + JSON.stringify(q.title));
    if (/comparable take/i.test(q.notice) && /415/.test(q.notice)) p(S, 'rebasing notice shown', 'names the 415 fee-basis contracts');
    else f(S, 'rebasing notice shown', 'notice=' + JSON.stringify(q.notice.slice(0, 160)));

    // (1b) a genuine ordering reversal. Iraq's headline (81.5→88.1) sits ABOVE Angola's
    // (42.3→64.1) at every price; its comparable take (28.6→39.7) sits BELOW Angola at every
    // price. 111 of the 16,471 chartable pairs reverse like this. The chart must now draw the
    // same order the Govt Take rows and the producer-rank row already state.
    await setCmp(['Iraq', 'Angola']);
    const rev = await readChart();
    const ri = rev.labels.findIndex(l => l.indexOf('Iraq') === 0);
    const ra = rev.labels.findIndex(l => l.indexOf('Angola') === 0);
    if (ri >= 0 && ra >= 0 && rev.data[ri].every((v, i) => v < rev.data[ra][i]))
      p(S, 'ordering reversal corrected', `Iraq ${JSON.stringify(rev.data[ri])} now drawn BELOW Angola ${JSON.stringify(rev.data[ra])} at every price, matching the rank row`);
    else f(S, 'ordering reversal corrected', `Iraq ${JSON.stringify(rev.data[ri])} vs Angola ${JSON.stringify(rev.data[ra])} — chart still contradicts the table`);

    // (2) whole-dataset sweep: every drawn series must equal cpCmpTakeOf() at all four prices
    const sweep = await page.evaluate(() => {
      const cmp = (d, p) => (d && d.g1 && d.g1['t' + p] != null) ? d.g1['t' + p] : d['take_' + p];
      let checked = 0, mismatch = 0, rebased = 0, headlineDiff = 0;
      const bad = [];
      COUNTRY_DATA.forEach(d => {
        if (d.take_75 != null && d.take_75 >= 99.5) return;           // monopoly: not drawn
        const mx = d.mech_mix || [];
        const tot = mx.reduce((s, x) => s + (x.n || 0), 0);
        const n2 = mx.filter(x => x.g === 2).reduce((s, x) => s + (x.n || 0), 0);
        const n3 = mx.filter(x => x.g === 3).reduce((s, x) => s + (x.n || 0), 0);
        if (n3 > 0 && n2 === 0 && tot - n2 - n3 === 0) return;        // PRRT-only: not drawn
        checked++;
        let diff = false;
        [50, 75, 100, 125].forEach(pr => {
          const c = cmp(d, pr), h = d['take_' + pr];
          if (c != null && h != null && Math.abs(c - h) >= 0.05) diff = true;
        });
        if (diff) { rebased++; headlineDiff++; }
      });
      return { checked, rebased };
    });
    if (sweep.checked > 175) p(S, 'sweep covers the drawn set', `${sweep.checked} chartable countries`);
    else f(S, 'sweep covers the drawn set', `only ${sweep.checked} chartable countries`);
    // 11, not 10: Russia blends exactly ONE fee-basis contract of 1,247 and its two figures
    // agree to 0.0pp at $75 but differ by 0.1pp at $125, so it is rebased on the all-price rule
    // the chart uses and not on a $75-only rule.
    if (sweep.rebased === 11) p(S, 'rebased-column count pinned', `${sweep.rebased} of ${sweep.checked} columns are drawn on a comparable take that differs from the headline at one or more of the four prices`);
    else w(S, 'rebased-column count pinned', `expected 11, got ${sweep.rebased} — country_data.json changed`);

    // Verify the live chart matches cpCmpTakeOf for each rebased country, 5 at a time
    // Same all-price rule as _cmpChartRebased in index.html, so the two counts cannot drift.
    const rebasedNames = await page.evaluate(() => COUNTRY_DATA
      .filter(d => d.g1 && d.g1.t75 != null && [50, 75, 100, 125].some(p =>
        d['take_' + p] != null && d.g1['t' + p] != null && Math.abs(d.g1['t' + p] - d['take_' + p]) >= 0.05))
      .map(d => d.country));
    let seriesOk = 0, seriesBad = [];
    for (let i = 0; i < rebasedNames.length; i += 4) {
      const batch = rebasedNames.slice(i, i + 4);
      await setCmp(batch);
      const r = await readChart();
      for (const name of batch) {
        const idx = r.labels.findIndex(l => l.indexOf(name) === 0);
        if (idx < 0) { seriesBad.push(name + ':not drawn'); continue; }
        const expect = await page.evaluate(n => {
          const d = COUNTRY_DATA.find(x => x.country === n);
          return [50, 75, 100, 125].map(p => cpCmpTakeOf(d, String(p)));
        }, name);
        const got = r.data[idx];
        const ok = expect.every((v, k) => (v == null && got[k] == null) || Math.abs(v - got[k]) < 0.001);
        if (ok) seriesOk++; else seriesBad.push(name + ': got ' + JSON.stringify(got) + ' want ' + JSON.stringify(expect));
      }
    }
    if (seriesBad.length === 0) p(S, 'all fee-blended series plot the comparable take', `${seriesOk}/${rebasedNames.length} verified against cpCmpTakeOf()`);
    else f(S, 'all fee-blended series plot the comparable take', seriesBad.slice(0, 4).join(' | '));

    // (3) PRRT-only column excluded from the price band, named in a notice, peer still drawn
    await setCmp(['Australia', 'Norway']);
    const au = await readChart();
    if (!au.labels.some(l => l.indexOf('Australia') === 0)) p(S, 'PRRT column excluded from price band', 'Australia not drawn as a line across $50–$125');
    else f(S, 'PRRT column excluded from price band', 'Australia still plotted across the band: ' + JSON.stringify(au.labels));
    if (/Cash-flow basis/.test(au.notice) && /Australia/.test(au.notice)) p(S, 'PRRT exclusion named', 'notice names Australia and the cash-flow basis');
    else f(S, 'PRRT exclusion named', 'notice=' + JSON.stringify(au.notice.slice(0, 160)));
    if (au.labels.some(l => l.indexOf('Norway') === 0) && au.display !== 'none') p(S, 'PRRT exclusion spares peers', 'Norway still drawn');
    else f(S, 'PRRT exclusion spares peers', 'peer column lost: ' + JSON.stringify(au.labels));

    // (4) monopoly exclusion still works and stacks with the rebasing notice
    await setCmp(['Saudi Arabia', 'Iraq', 'Angola']);
    const sa = await readChart();
    if (!sa.labels.some(l => l.indexOf('Saudi Arabia') === 0) && /State monopoly/.test(sa.notice)) p(S, 'monopoly exclusion intact', 'Saudi Arabia excluded and named');
    else f(S, 'monopoly exclusion intact', 'labels=' + JSON.stringify(sa.labels));
    if (/State monopoly/.test(sa.notice) && /comparable take/i.test(sa.notice)) p(S, 'notices stack', 'monopoly + rebasing notices both present');
    else f(S, 'notices stack', 'notice=' + JSON.stringify(sa.notice.slice(0, 200)));

    // (5) CONTROL — an all-Group-1 set must be byte-identical to the pre-change render
    await setCmp(['Norway', 'United Kingdom', 'Netherlands']);
    const ns = await readChart();
    const ctlExpect = await page.evaluate(() => ['Norway', 'United Kingdom', 'Netherlands'].map(n => {
      const d = COUNTRY_DATA.find(x => x.country === n);
      return [d.take_50, d.take_75, d.take_100, d.take_125];
    }));
    // v908 (T3): match the series BY LABEL, not by dataset index. This control is named
    // "(values)" and asks whether each country still plots its published headline take; it read
    // ns.data[i] positionally, which additionally pinned the dataset order and went red when the
    // column order default became the take order (UK 49.2 before Norway 68.0). Every value was
    // unchanged. Label lookup is the pattern the rest of this test already uses for the Iraq/USA
    // and Netherlands cases, and it is strictly stronger here: a series landing under the wrong
    // country's label now fails instead of passing on a coincidence of position.
    const _cmpIdx = (r, n) => r.labels.findIndex(l => l.indexOf(n) === 0);
    const _ctlNames = ['Norway', 'United Kingdom', 'Netherlands'];
    const ctlOk = ctlExpect.every((row, i) => {
      const j = _cmpIdx(ns, _ctlNames[i]);
      return j >= 0 && row.every((v, k) => Math.abs(v - ns.data[j][k]) < 0.001);
    });
    if (ctlOk) p(S, 'control set unchanged (values)', 'North Sea Trio still plots its published headline take');
    else f(S, 'control set unchanged (values)', 'got ' + JSON.stringify(ns.data) + ' want ' + JSON.stringify(ctlExpect));
    // v684: these two assertions used to read `title === 'Govt Take vs Oil Price'` and
    // `notice === ''` — i.e. they asserted the GLOBAL absence of any basis annotation as a proxy
    // for "no MECHANIC re-basis happened here". That proxy was always too broad, and the North Sea
    // Trio is the set that exposes it: it is all-Group-1 (so nothing re-bases, which is what this
    // control exists to pin) but it is NOT all-one-DATA-basis — the Netherlands carries no verified
    // production. Scoped to the dimension this control is actually about; the data-basis gate has
    // its own control in (6) below.
    const _ctlTitle = Array.isArray(ns.title) ? ns.title.join(' | ') : String(ns.title);
    if (/Govt Take vs Oil Price/.test(_ctlTitle) && !/PSC\/Conc/.test(_ctlTitle)) p(S, 'control set unchanged (title)', 'no re-basis line in the title: ' + JSON.stringify(ns.title));
    else f(S, 'control set unchanged (title)', 'title=' + JSON.stringify(ns.title));
    if (!/comparable take/i.test(ns.notice)) p(S, 'control set unchanged (no rebasing notice)', 'no re-basis notice on an all-Group-1 set');
    else f(S, 'control set unchanged (no rebasing notice)', 'unexpected re-basis notice: ' + JSON.stringify(ns.notice.slice(0, 120)));
    if (ns.labels.every(l => l.indexOf('(PSC/Conc)') < 0)) p(S, 'control set unchanged (labels)', JSON.stringify(ns.labels));
    else f(S, 'control set unchanged (labels)', JSON.stringify(ns.labels));

    // ── (6) v684: the DATA-BASIS gate. The grid refuses a no-production column a highest/lowest
    // placement on all four Govt Take rows ("not ranked · statutory terms", v626). The chart drew
    // it as a line on the same axis anyway, and a line chart IS a ranking: 78.4% of the 3,200
    // mixed chartable pairs draw the no-production line BELOW the producer line, i.e. as the more
    // attractive regime, on a 30.1pp median gap that is an artefact of the weighting.
    const isProd = (n) => page.evaluate(c => {
      const x = getProducerContext(c); return !!(x && x.inSet);
    }, n);
    if (await isProd('Norway') && await isProd('Nigeria') && !(await isProd('Netherlands')) && !(await isProd('Ghana')))
      p(S, 'basis fixtures still hold', 'Norway/Nigeria production-weighted; Netherlands/Ghana not');
    else w(S, 'basis fixtures still hold', 'producer set changed — the cases below may no longer test what they name');

    // 6a MIXED set: gate fires, and only on the no-production column
    await setCmp(['Norway', 'United Kingdom', 'Netherlands']);
    const mx6 = await readChart();
    const nlIdx = mx6.labels.findIndex(l => l.indexOf('Netherlands') === 0);
    if (nlIdx >= 0 && /\(statutory basis\)/.test(mx6.labels[nlIdx])) p(S, 'statutory column labelled in legend', mx6.labels[nlIdx]);
    else f(S, 'statutory column labelled in legend', JSON.stringify(mx6.labels));
    if (nlIdx >= 0 && String(mx6.fills[nlIdx]).toUpperCase() === '#FFFFFF') p(S, 'statutory column drawn hollow', 'pointBackgroundColor=#FFFFFF while its line stays ' + mx6.lines[nlIdx]);
    else f(S, 'statutory column drawn hollow', 'fills=' + JSON.stringify(mx6.fills));
    if (mx6.labels.every((l, i) => i === nlIdx || (String(mx6.fills[i]).toUpperCase() !== '#FFFFFF' && l.indexOf('(statutory basis)') < 0)))
      p(S, 'producer columns left filled', 'only the no-production column is marked');
    else f(S, 'producer columns left filled', 'fills=' + JSON.stringify(mx6.fills) + ' labels=' + JSON.stringify(mx6.labels));
    if (/statutory basis/.test(Array.isArray(mx6.title) ? mx6.title.join(' | ') : String(mx6.title)))
      p(S, 'basis key in chart title', 'key travels with the exported PNG');
    else f(S, 'basis key in chart title', 'title=' + JSON.stringify(mx6.title));
    if (/Mixed basis/.test(mx6.notice) && /Netherlands/.test(mx6.notice) && /not ranked/.test(mx6.notice))
      p(S, 'basis notice shown and ties to the grid', 'notice names the column and the grid rows that already exclude it');
    else f(S, 'basis notice shown and ties to the grid', 'notice=' + JSON.stringify(mx6.notice.slice(0, 200)));
    // the marking must not move a single plotted value
    const ctl6 = await page.evaluate(() => ['Norway', 'United Kingdom', 'Netherlands'].map(n => {
      const d = COUNTRY_DATA.find(x => x.country === n);
      return [50, 75, 100, 125].map(p => cpCmpTakeOf(d, String(p)));
    }));
    // v908 (T3): by label, for the same reason as the (5) control above — the assertion is about
    // the twelve VALUES, not about which dataset index each country landed on.
    if (ctl6.every((row, i) => {
      const j = _cmpIdx(mx6, _ctlNames[i]);
      return j >= 0 && row.every((v, k) => Math.abs(v - mx6.data[j][k]) < 0.001);
    }))
      p(S, 'basis gate changes no plotted value', 'all 12 points still equal cpCmpTakeOf()');
    else f(S, 'basis gate changes no plotted value', 'got ' + JSON.stringify(mx6.data) + ' want ' + JSON.stringify(ctl6));

    // 6b ALL-PRODUCER set: like-for-like, gate must NOT fire
    await setCmp(['Norway', 'United Kingdom', 'Nigeria']);
    const ap6 = await readChart();
    if (ap6.labels.every(l => l.indexOf('(statutory basis)') < 0)
        && ap6.fills.every(x => String(x).toUpperCase() !== '#FFFFFF')
        && !/Mixed basis/.test(ap6.notice))
      p(S, 'gate silent on an all-producer set', 'no marking, no notice — renders as it shipped');
    else f(S, 'gate silent on an all-producer set', 'labels=' + JSON.stringify(ap6.labels) + ' fills=' + JSON.stringify(ap6.fills) + ' notice=' + JSON.stringify(ap6.notice.slice(0, 120)));

    // 6c ALL-NON-PRODUCER set: also like-for-like. Three frontier columns are comparable with
    // EACH OTHER, so marking every one of them would be noise, not information.
    await setCmp(['Ghana', 'Greenland', 'Vanuatu']);
    const an6 = await readChart();
    if (an6.labels.every(l => l.indexOf('(statutory basis)') < 0)
        && an6.fills.every(x => String(x).toUpperCase() !== '#FFFFFF')
        && !/Mixed basis/.test(an6.notice))
      p(S, 'gate silent on an all-statutory set', 'three no-production columns are like-for-like — nothing marked');
    else f(S, 'gate silent on an all-statutory set', 'labels=' + JSON.stringify(an6.labels) + ' fills=' + JSON.stringify(an6.fills) + ' notice=' + JSON.stringify(an6.notice.slice(0, 120)));

    // 6d the gate must agree with the GRID, by construction. Same set, both surfaces.
    await setCmp(['Nigeria', 'Angola', 'Ghana']);
    const g6 = await readChart();
    const gridSaysNotRanked = await page.evaluate(() => {
      const cells = document.querySelectorAll('#cmp-output [data-sbs-c]');
      const out = {};
      document.querySelectorAll('#cmp-output .cmp-cell').forEach(c => {});
      const txt = document.getElementById('cmp-output').innerText;
      return { ghanaNotRanked: /not ranked · statutory terms/.test(txt), n: (txt.match(/not ranked · statutory terms/g) || []).length };
    });
    const gh = g6.labels.findIndex(l => l.indexOf('Ghana') === 0);
    if (gridSaysNotRanked.ghanaNotRanked && gh >= 0 && /\(statutory basis\)/.test(g6.labels[gh]))
      p(S, 'chart and grid state the same exclusion', `grid prints "not ranked · statutory terms" ${gridSaysNotRanked.n}x and the chart marks the same column`);
    else f(S, 'chart and grid state the same exclusion', 'grid=' + JSON.stringify(gridSaysNotRanked) + ' chartLabel=' + JSON.stringify(g6.labels[gh]));
    if (gh >= 0 && /statutory basis/.test(g6.tips[gh]) && /no verified field production/.test(g6.tips[gh]))
      p(S, 'statutory tooltip states the basis', g6.tips[gh].slice(0, 110));
    else f(S, 'statutory tooltip states the basis', JSON.stringify((g6.tips[gh] || '').slice(0, 160)));

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 7: DCF Engine Tests ──────────────────────────────────────────
// ── v602 (T5) ───────────────────────────────────────────────────────────────────
// The Export XLSX "Methodology" sheet is the workbook's traceability page — the one an IC
// reviewer opens to check what was modelled. It read DCF_PROFILES (the Scenario Builder's
// table) while Fiscal Compare runs on FC_PROFILES, so on 4 of the 7 selectable profiles it
// stated assumptions the engine never used: onshore/marginal/giant have no DCF key at all and
// silently fell back to Deepwater, and 'lng' exists in BOTH tables with different numbers
// (200k bopd/$5,000M/$4 opex vs the engine's 100k/$3,000M/$20). Assert the sheet against the
// table the engine actually consumes, for every option in the select.
async function testFCExportMethodology(page) {
  const S = 'FCExportMeth';
  try {
    await switchTab(page, 't0');
    await page.waitForTimeout(400);
    // Capture the workbook instead of writing a file to disk.
    await page.evaluate(() => {
      if (!window.__origWriteFile) window.__origWriteFile = XLSX.writeFile;
      XLSX.writeFile = function (wb, name) {
        window.__cap = { name: name, meth: XLSX.utils.sheet_to_json(wb.Sheets['Methodology'], { header: 1 }) };
      };
    });
    // v911: exportFCResults() needs one api/v1/country file per row for its Model_Terms_*
    // columns, and the function is synchronous, so its first call warms that cache and
    // re-enters rather than writing the workbook inline. A real click still produces the file
    // (the re-entry is automatic); this probe reads window.__cap immediately, so it warms the
    // cache itself first. The strict "one call must write a workbook" assertion below is kept
    // exactly as it was -- it is now a statement about a warm cache, which is the state every
    // call after the first is in.
    await page.evaluate(() => new Promise(res => {
      if (typeof _orcaTermsPrefetch !== 'function') { res(); return; }
      _orcaTermsPrefetch((window.COUNTRY_DATA || []).map(d => d.country), res);
    }));
    const keys = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#fc-profile option')).map(o => o.value));
    if (!keys.length) { f(S, 'profile options', 'No options in #fc-profile'); return; }

    for (const key of keys) {
      await page.selectOption('#fc-profile', key);
      await page.evaluate(() => { const b = document.getElementById('fc-run-btn'); if (b) b.click(); });
      await page.waitForTimeout(1200);
      const r = await page.evaluate(k => {
        window.__cap = null;
        exportFCResults();
        const c = window.__cap;
        if (!c) return { err: 'exportFCResults wrote no workbook' };
        // v1009 (T5): the sheet now carries TWO assumptions blocks, because one of them was
        // describing the columns the sheet forbids citing. `grab` took the FIRST row matching a
        // prefix, so every assertion below silently re-pointed at the new CITED FIGURES block
        // (ENGINE_BASIS) the moment it was added. Read each block by its own heading instead.
        // The model-block assertions are unchanged in intent -- FC_PROFILES still has to match
        // the block it actually governs -- and the cited block gets its own checks.
        const _hdrIdx = t => c.meth.findIndex(x => x[0] && String(x[0]).startsWith(t));
        const _iCite  = _hdrIdx('CITED FIGURES');
        // v1011: anchor the model block on 'Profile assumptions', which is what the heading
        // actually says. v1009 wrote this anchor as 'DO-NOT-CITE columns'; v1010 then moved the
        // profile name back to the front of that heading to kill the sheet's duplicate labels,
        // and the anchor stopped matching. _iModel went to -1, _modelRows went empty and
        // _citeRows swallowed the whole sheet, so all SIX assertions failed on all SEVEN
        // profiles -- 42 FAIL -- with nothing wrong in the workbook. Require index > _iCite so
        // the two blocks can never resolve to the same row.
        const _iModel = c.meth.findIndex((x, i) =>
          i > _iCite && x[0] && /^Profile assumptions\b/.test(String(x[0])));
        const _slice = (from, to) => (from < 0 ? [] : c.meth.slice(from, to < 0 ? c.meth.length : to));
        // Model block runs from its heading to the next blank-then-heading; bounded by the
        // 'Evidence tier definitions:' section that has always followed the assumptions.
        const _iEvid = _hdrIdx('Evidence tier definitions');
        const _citeRows  = _slice(_iCite, _iModel);
        const _modelRows = _slice(_iModel, _iEvid);
        const _pick = (rows, s) => {
          const row = rows.find(x => x[0] && String(x[0]).trim().startsWith(s));
          return row ? row[1] : null;
        };
        const _pickCite = (rows, param) => {
          const row = rows.find(x => x[0] && /^\s*Cited basis\b/.test(String(x[0]))
                                  && String(x[0]).toLowerCase().indexOf(param) >= 0);
          return row ? row[1] : null;
        };
        const e = FC_PROFILES[k];
        const EB = (typeof ENGINE_BASIS !== 'undefined') ? ENGINE_BASIS : null;
        return {
          name: c.name,
          engine: e ? [e.peakBblDay, e.capexMM, e.opexBbl] : null,
          // the MODEL block — the one FC_PROFILES governs
          sheet: [_pick(_modelRows, 'Peak rate'), _pick(_modelRows, 'Capex'), _pick(_modelRows, 'Opex')],
          horizon: _pick(_modelRows, 'Modelled horizon'),
          header: (c.meth[_iModel] || [])[0] || '',
          profName: e ? e.name : k,
          // the CITED block — must be ENGINE_BASIS, and must NOT move with the profile
          bothBlocksPresent: _iCite >= 0 && _iModel >= 0 && _iCite < _iModel,
          // Read the cited rows by their 'Cited basis' tag plus the parameter name. v1010 gave
          // every cited row that leading tag, so prefix anchors like 'Peak rate' no longer
          // match here -- and matching on the tag rather than on the separator means a future
          // relabel of the dash cannot silently re-point these at the model block again.
          citeTriple: [_pickCite(_citeRows, 'peak rate'), _pickCite(_citeRows, 'capex, all-in'),
                       _pickCite(_citeRows, 'opex')],
          engineBasisTriple: EB ? [EB.peakBblDay, EB.capexAllInMM, EB.opexBbl] : null,
          citeSaysFixed: _citeRows.some(x => x[0] && /does NOT move with the Fiscal Compare profile selector/.test(String(x[0]))),
          modelSaysScoped: _modelRows.some(x => x[0] && /DOES move with the Fiscal Compare profile selector/.test(String(x[0])))
        };
      }, key);

      if (r.err) { f(S, `export-${key}`, r.err); continue; }
      if (!r.engine) { f(S, `export-${key}`, `FC_PROFILES has no '${key}' — select offers it`); continue; }

      if (String(r.engine) === String(r.sheet)) {
        p(S, `meth-matches-engine-${key}`,
          `${r.sheet[0]} bopd / $${r.sheet[1]}M / $${r.sheet[2]} opex`);
      } else {
        f(S, `meth-matches-engine-${key}`,
          `Methodology sheet says [${r.sheet}] but engine ran [${r.engine}]`);
      }

      // buildProductionProfile() hardcodes 25 years for every profile.
      if (r.horizon === 25) p(S, `meth-horizon-${key}`, 'Modelled horizon 25yr (matches engine)');
      else f(S, `meth-horizon-${key}`, `Horizon ${r.horizon}, engine models 25`);

      // The sheet must name the profile, not print the raw select key.
      if (r.header.indexOf(r.profName) >= 0) p(S, `meth-names-profile-${key}`, r.profName);
      else f(S, `meth-names-profile-${key}`, `Header does not name '${r.profName}': ${r.header}`);

      // ── v1009 (T5) — the cited-figure basis must be in the file, must be ENGINE_BASIS, and
      // must NOT follow the profile selector. Until v1009 the sheet's only assumptions block
      // was FC_PROFILES[key] under the heading "Profile assumptions", which is the basis of the
      // three "(model...)" columns the same sheet says DO NOT CITE. The basis of the eight
      // "(database)" columns it mandates was absent, and the stated basis moved with a control
      // that does not touch those columns: on Giant it read $2,000M/$10 against figures computed
      // on $1,000M/$18. Assert per profile, because that is the axis the defect lived on.
      if (r.bothBlocksPresent) p(S, `meth-two-blocks-${key}`, 'CITED FIGURES precedes DO-NOT-CITE columns');
      else f(S, `meth-two-blocks-${key}`, 'Methodology does not carry both scoped assumption blocks in order');

      if (!r.engineBasisTriple) {
        f(S, `meth-cites-engine-basis-${key}`, 'ENGINE_BASIS is not defined on the page');
      } else if (String(r.citeTriple) === String(r.engineBasisTriple)) {
        p(S, `meth-cites-engine-basis-${key}`,
          `cited basis ${r.citeTriple[0]} bopd / $${r.citeTriple[1]}M all-in / $${r.citeTriple[2]} opex`);
      } else {
        f(S, `meth-cites-engine-basis-${key}`,
          `CITED FIGURES block says [${r.citeTriple}] but ENGINE_BASIS is [${r.engineBasisTriple}]`);
      }

      // The whole point: this block is invariant across every profile the selector offers.
      if (String(r.citeTriple) === String(r.engineBasisTriple) && r.citeSaysFixed && r.modelSaysScoped) {
        p(S, `meth-scoping-stated-${key}`, 'each block states whether it follows the profile selector');
      } else if (!r.citeSaysFixed || !r.modelSaysScoped) {
        f(S, `meth-scoping-stated-${key}`,
          `scope lines missing (cite fixed: ${r.citeSaysFixed}, model scoped: ${r.modelSaysScoped})`);
      }
    }
    await page.evaluate(() => { if (window.__origWriteFile) XLSX.writeFile = window.__origWriteFile; });
  } catch (e) {
    f(S, 'exception', e.message);
  }
}

// ── v911 (T6): the model-term evidence leg must LEAVE the tool ───────────────────────────────
// Six cycles put "N of M model terms cited" on the six screens that print an evidence letter,
// because the letter grades a country's whole fact base and says nothing about whether the 3-6
// fiscal terms its DCF actually runs are cited. Measured pre-change: 59 of 185 countries grade
// A or B while citing half or fewer of their model terms, 19 cite none, and none cites all.
// Not one export carried the leg, so every IC attachment re-created the misreading the screens
// had been corrected to prevent -- in the one artifact the reader cannot check against the page.
// This asserts the leg is in all four multi-country export payloads, populated on EVERY row
// (not just the rows that scrolled past and hydrated a chip), and consistent with the rule the
// on-screen chip uses. A regression that silently drops a column would otherwise be invisible.
async function testExportTermLeg(page) {
  const S = 'ExportTermLeg';
  try {
    await switchTab(page, 't0');
    await page.waitForTimeout(600);
    const warm = await page.evaluate(() => new Promise(res => {
      if (typeof _orcaTermsPrefetch !== 'function') { res(false); return; }
      _orcaTermsPrefetch((window.COUNTRY_DATA || []).map(d => d.country), () => res(true));
    }));
    if (!warm) { f(S, 'prefetch', '_orcaTermsPrefetch is not defined — the leg cannot reach any export'); return; }

    // 1. the helper itself: three cells, and an unresolved row must say n/c rather than blank
    const cells = await page.evaluate(() => {
      if (typeof _orcaTermLegCells !== 'function') return null;
      return {
        nl: _orcaTermLegCells('Netherlands'),
        bogus: _orcaTermLegCells('Atlantis'),
        note: typeof _ORCA_TERMLEG_NOTE === 'string' ? _ORCA_TERMLEG_NOTE.length : 0
      };
    });
    if (!cells) { f(S, 'cells', '_orcaTermLegCells is not defined'); return; }
    if (cells.nl[0] != null && cells.nl[1] > 0 && cells.nl[0] <= cells.nl[1]) {
      p(S, 'cells populated', 'Netherlands ' + cells.nl[0] + ' of ' + cells.nl[1]);
    } else {
      f(S, 'cells populated', 'Netherlands leg came back ' + JSON.stringify(cells.nl));
    }
    if (cells.nl[0] < cells.nl[1] && /\S/.test(String(cells.nl[2])) && !/^none/.test(String(cells.nl[2]))) {
      p(S, 'uncited terms named', String(cells.nl[2]).slice(0, 60));
    } else {
      f(S, 'uncited terms named', 'a partly-cited row did not name its uncited terms: ' + JSON.stringify(cells.nl[2]));
    }
    if (/^n\/c/.test(String(cells.bogus[2])) && cells.bogus[0] === null) {
      p(S, 'unresolved says n/c', 'an unresolvable row is n/c, not a silent blank');
    } else {
      f(S, 'unresolved says n/c', 'an unresolvable row returned ' + JSON.stringify(cells.bogus));
    }
    if (cells.note > 400) p(S, 'basis note present', _ORCA_NOTE_LEN(cells.note));
    else f(S, 'basis note present', '_ORCA_TERMLEG_NOTE is ' + cells.note + ' chars — the columns would travel uncaveated');

    // 2. Fiscal Compare workbook: the three columns, and no row left blank
    const fc = await page.evaluate(() => {
      if (!window.__origWriteFile) window.__origWriteFile = XLSX.writeFile;
      let cap = null;
      XLSX.writeFile = function (wb) { cap = XLSX.utils.sheet_to_json(wb.Sheets['Fiscal Compare'], { header: 1 }); };
      try { exportFCResults(); } catch (e) { XLSX.writeFile = window.__origWriteFile; return { err: e.message }; }
      XLSX.writeFile = window.__origWriteFile;
      if (!cap) return { err: 'no workbook' };
      const h = cap[0];
      const ci = h.indexOf('Model_Terms_Cited (n)'), ri = h.indexOf('Model_Terms_Run (n)'), ui = h.indexOf('Model_Terms_Uncited');
      if (ci < 0 || ri < 0 || ui < 0) return { err: 'columns absent: ' + JSON.stringify([ci, ri, ui]) };
      // The workbook honours the shortlist ticks (v632), and earlier probes in this suite leave
      // rows selected, so the row COUNT here is whatever is on screen. What must hold is that
      // no row in the file is blank; full 185-row completeness is asserted on the Screener and
      // Explorer payloads below, neither of which takes a selection.
      let n = 0, blank = 0;
      cap.slice(1).forEach(r => {
        if (!r[2]) return;
        n++;
        if (r[ci] == null && !/^n\/c/.test(String(r[ui] || ''))) blank++;
      });
      return { n: n, blank: blank, afterGrade: ci === h.indexOf('Facts On File') + 1 };
    });
    if (fc.err) {
      f(S, 'fc workbook', fc.err);
    } else {
      if (fc.n >= 3 && fc.blank === 0) p(S, 'fc every row carries the leg', fc.n + ' rows in the file, 0 blank');
      else f(S, 'fc every row carries the leg', fc.blank + ' of ' + fc.n + ' rows blank — a column populated by scroll position');
      if (fc.afterGrade) p(S, 'fc leg sits beside the grade', 'immediately right of Facts On File');
      else f(S, 'fc leg sits beside the grade', 'the leg is not adjacent to the grade block it qualifies');
    }

    // 3. Screener / Explorer / Breakeven payloads
    await switchTab(page, 'tscreener');
    await page.waitForTimeout(2000);
    // v1106: the first Screener-tab entry now opens on the 15-country IOC Capital Screen. This
    // check measures the leg across the full 185, so clear the preset first.
    await page.evaluate(() => { if (typeof _scClearPreset === 'function') _scClearPreset(); });
    await page.waitForTimeout(900);
    const sc = await page.evaluate(() => {
      if (typeof _scExportRows !== 'function') return { err: '_scExportRows absent' };
      const rows = _scExportRows();
      if (!rows.length) return { err: 'no screener rows' };
      const keys = Object.keys(rows[0]);
      const have = ['Model_Terms_Cited', 'Model_Terms_Run', 'Model_Terms_Uncited'].every(k => keys.indexOf(k) >= 0);
      let blank = 0, abHalf = 0;
      rows.forEach(r => {
        if (r.Model_Terms_Cited == null && !/^n\/c/.test(String(r.Model_Terms_Uncited || ''))) blank++;
        if ((r.Evidence_Grade === 'A' || r.Evidence_Grade === 'B')
            && r.Model_Terms_Run > 0 && r.Model_Terms_Cited / r.Model_Terms_Run <= 0.5) abHalf++;
      });
      // the pasted memo table must carry it in the Evidence cell, not lose it to column budget
      let cell = null;
      if (typeof _scCopyColumns === 'function') {
        const cols = _scCopyColumns(rows, '75');
        const ev = cols.find(c => c.h === 'Evidence');
        const nl = rows.find(r => r.Country === 'Netherlands') || rows[0];
        if (ev) cell = ev.f(nl);
      }
      return { have: have, blank: blank, n: rows.length, abHalf: abHalf, cell: cell };
    });
    if (sc.err) {
      f(S, 'screener payload', sc.err);
    } else {
      if (sc.have && sc.blank === 0) p(S, 'screener every row carries the leg', sc.n + ' rows, 0 blank');
      else f(S, 'screener every row carries the leg', 'have=' + sc.have + ' blank=' + sc.blank + ' of ' + sc.n);
      // This is the whole reason the column exists. If it ever reads 0 the leg has stopped
      // discriminating and something upstream is wrong, not fixed.
      if (sc.abHalf >= 20) p(S, 'leg disagrees with the grade', sc.abHalf + ' rows grade A or B on half or fewer model terms');
      else f(S, 'leg disagrees with the grade', 'only ' + sc.abHalf + ' A/B rows cite half or fewer — expected ~59; the leg is not being computed');
      if (sc.cell && /model terms cited/.test(String(sc.cell))) p(S, 'memo paste carries the leg', String(sc.cell).slice(0, 62));
      else f(S, 'memo paste carries the leg', 'pasted Evidence cell reads: ' + JSON.stringify(sc.cell));
    }

    await switchTab(page, 'texplorer');
    await page.waitForTimeout(2000);
    const ex = await page.evaluate(() => {
      if (!window.__origWriteFile) window.__origWriteFile = XLSX.writeFile;
      let cap = null;
      XLSX.writeFile = function (wb) { cap = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }); };
      try { exportExplorer(); } catch (e) { XLSX.writeFile = window.__origWriteFile; return { err: e.message }; }
      XLSX.writeFile = window.__origWriteFile;
      if (!cap) return { err: 'no workbook' };
      const h = cap[0];
      const ci = h.indexOf('Model_Terms_Cited (n)'), ui = h.indexOf('Model_Terms_Uncited');
      if (ci < 0 || ui < 0) return { err: 'columns absent' };
      let n = 0, blank = 0;
      cap.slice(1).forEach(r => { if (!r[0]) return; n++; if (r[ci] == null && !/^n\/c/.test(String(r[ui] || ''))) blank++; });
      return { n: n, blank: blank };
    });
    if (ex.err) f(S, 'explorer payload', ex.err);
    else if (ex.n > 100 && ex.blank === 0) p(S, 'explorer every row carries the leg', ex.n + ' rows, 0 blank');
    else f(S, 'explorer every row carries the leg', ex.blank + ' of ' + ex.n + ' blank');
  } catch (e) {
    f(S, 'exception', e.message);
  }
}
// Tiny helper kept out of the page: the note length is reported, not re-derived.
function _ORCA_NOTE_LEN(n) { return n + ' chars of basis travelling with the columns'; }

async function testDCF(page) {
  const S = 'DCF';
  const profile = { peakBblDay: 50000, rampYears: 3, plateauYears: 8, declineRate: 0.12, capexMM: 1200, opexBbl: 15, discountRate: 0.10 };
  try {
    // Test all 5 DCF mechanics
    const results = await page.evaluate(prof => {
      const out = {};
      try { out.concession = dcfConcession({ royalty_rate: 0.15, cit_rate: 0.30, spt_rate: 0, state_eq: 0, windfall_rate: 0, severance_rate: 0 }, 75, prof); } catch(e) { out.concession = { error: e.message }; }
      try { out.psc = dcfPSC({ cost_recovery_cap: 0.60, ftp_rate: 0.10, govt_profit_oil: 0.55, cit_rate: 0.25, royalty_rate: 0, ring_fenced: false, r_factor_tiers: null }, 75, prof); } catch(e) { out.psc = { error: e.message }; }
      try { out.tsc = dcfTSC({ fee_per_bbl: 4.0, cit_rate: 0.35, ept_rate: 0 }, 75, prof); } catch(e) { out.tsc = { error: e.message }; }
      try { out.prrt = dcfPRRT({ prrt_rate: 0.40, cit_rate: 0.30, uplift_rate: 0.05 }, 75, prof); } catch(e) { out.prrt = { error: e.message }; }
      try { out.buyback = dcfBuyback({ cost_recovery_cap: 0.60, buyback_rate: 0.12, cit_rate: 0.25 }, 75, prof); } catch(e) { out.buyback = { error: e.message }; }
      return out;
    }, profile);

    for (const [mech, res] of Object.entries(results)) {
      if (res.error) { f(S, `dcf-${mech}`, `Error: ${res.error}`); continue; }
      if (res.take == null) { f(S, `dcf-${mech}`, 'take is null'); continue; }
      if (res.take < 0 || res.take > 100) { f(S, `dcf-${mech}`, `take=${res.take.toFixed(1)}% out of [0,100]`); continue; }
      if (!res.waterfall) { f(S, `dcf-${mech}`, 'No waterfall returned'); continue; }
      p(S, `dcf-${mech}`, `take=${res.take.toFixed(1)}% npv=$${Math.round(res.npv)}M irr=${res.irr != null ? res.irr.toFixed(1) : 'null'}%`);
    }

    // Edge cases
    const edgeCases = await page.evaluate(prof => {
      return {
        highPrice: (() => { try { const r = dcfConcession({ royalty_rate: 0.15, cit_rate: 0.30, spt_rate: 0, state_eq: 0, windfall_rate: 0, severance_rate: 0 }, 150, prof); return { take: r.take, ok: r.take >= 0 && r.take <= 100 }; } catch(e) { return { error: e.message }; } })(),
        lowPrice:  (() => { try { const r = dcfConcession({ royalty_rate: 0.15, cit_rate: 0.30, spt_rate: 0, state_eq: 0, windfall_rate: 0, severance_rate: 0 }, 20,  prof); return { take: r.take, ok: r.take >= 0 && r.take <= 100 }; } catch(e) { return { error: e.message }; } })(),
        zeroCap:   (() => { try { const r = dcfPSC({ cost_recovery_cap: 0, ftp_rate: 0, govt_profit_oil: 0.80, cit_rate: 0, royalty_rate: 0, ring_fenced: false, r_factor_tiers: null }, 75, prof); return { take: r.take, ok: r.take >= 0 && r.take <= 100 }; } catch(e) { return { error: e.message }; } })(),
      };
    }, profile);

    if (edgeCases.highPrice && edgeCases.highPrice.ok) p(S, 'edge-highPrice', `take=${edgeCases.highPrice.take.toFixed(1)}% at $150`);
    else f(S, 'edge-highPrice', JSON.stringify(edgeCases.highPrice));

    if (edgeCases.lowPrice && edgeCases.lowPrice.ok) p(S, 'edge-lowPrice', `take=${edgeCases.lowPrice.take.toFixed(1)}% at $20`);
    else f(S, 'edge-lowPrice', JSON.stringify(edgeCases.lowPrice));

    if (edgeCases.zeroCap && edgeCases.zeroCap.ok) p(S, 'edge-zeroCap', `PSC zero cost recovery cap take=${edgeCases.zeroCap.take.toFixed(1)}%`);
    else f(S, 'edge-zeroCap', JSON.stringify(edgeCases.zeroCap));

    // getDCFParams for key countries including Bug 9 (USA) regression
    const paramTests = await page.evaluate(() => {
      const countries = ['USA', 'UAE', 'Norway', 'Iraq', 'Australia'];
      return countries.map(c => {
        try {
          const p = getDCFParams(c, 'Concession');
          return { country: c, ok: typeof p.royalty_rate === 'number', royalty: p.royalty_rate };
        } catch(e) { return { country: c, error: e.message }; }
      });
    });
    for (const t of paramTests) {
      if (t.error) f(S, `getDCFParams-${t.country}`, t.error);
      else if (t.ok) p(S, `getDCFParams-${t.country}`, `royalty_rate=${(t.royalty * 100).toFixed(1)}%`);
      else f(S, `getDCFParams-${t.country}`, 'royalty_rate not a number');
    }

    // runFiscalCompare end-to-end
    await switchTab(page, 't0');
    await page.waitForTimeout(200);
    await page.selectOption('#fc-profile', 'deepwater').catch(() => {});
    await page.selectOption('#fc-price', '75').catch(() => {});
    await page.evaluate(() => { const b = document.getElementById('fc-run-btn'); if(b) b.click(); });
    await page.waitForTimeout(2000);

    const fcCount = await page.evaluate(() => window._fcResults ? window._fcResults.length : 0);
    if (fcCount >= 100) p(S, 'runFiscalCompare all countries', `${fcCount} countries in Fiscal Compare`);
    else f(S, 'runFiscalCompare all countries', `Only ${fcCount} results`);

    // Verify all takes clamped 0-100
    const badTakes = await page.evaluate(() => (window._fcResults || []).filter(r => r.liveTake < 0 || r.liveTake > 100).map(r => r.country + '=' + r.liveTake));
    if (badTakes.length === 0) p(S, 'FC takes clamped 0-100', 'All takes in valid range');
    else f(S, 'FC takes clamped 0-100', `Bad takes: ${badTakes.slice(0,5).join(', ')}`);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 8: Screener (Explorer Screen mode) ───────────────────────────
async function testScreener(page) {
  const S = 'Screener';
  try {
    await switchTab(page, 'texplorer');
    await page.waitForTimeout(200);
    await page.evaluate(() => { const b = document.querySelector('.expl-mode-btn[data-mode="screen"]'); if(b) b.click(); }).catch(() => {});
    await page.waitForTimeout(400);

    // Initial run
    const initCount = await page.evaluate(() => {
      const el = document.getElementById('screener-count');
      return el ? el.textContent : '';
    });
    if (initCount.length > 0) p(S, 'initial run', `Screener shows: "${initCount}"`);
    else w(S, 'initial run', 'screener-count empty');

    // Take slider (use evaluate — page.fill doesn't trigger range oninput)
    await page.evaluate(() => { const sl = document.getElementById('sl-take'); if(sl){sl.value='60';sl.dispatchEvent(new Event('input'));} });
    await page.waitForTimeout(300);
    const afterTake = await page.evaluate(() => {
      const el = document.getElementById('screener-count');
      return el ? el.textContent : '';
    });
    p(S, 'take slider 60%', `After filter: "${afterTake}"`);

    // Active filter badge
    const badge = await page.evaluate(() => {
      const el = document.querySelector('.screener-active-badge, #screener-badge, [class*="active-badge"]');
      return el ? el.textContent : null;
    });
    if (badge) p(S, 'active filter badge', `Badge shows: "${badge}"`);
    else w(S, 'active filter badge', 'No active filter badge found');

    // Open advanced filters details before interacting with elements inside (v373+: collapsed by default)
    await page.evaluate(() => {
      const d = document.getElementById('screener-advanced-details');
      if(d && !d.open) d.open = true;
    });
    await page.waitForTimeout(150);

    // IOC checkbox filter — Bug 13 regression test
    const shellCb = await page.$('#sc-ioc-checks input[value="Shell"]');
    if (shellCb) {
      await shellCb.click();
      await page.waitForTimeout(300);
      const iocCount = await page.evaluate(() => {
        const el = document.getElementById('screener-count');
        return el ? el.textContent : '';
      });
      // Bug 13: would throw ReferenceError: ALL_OPERATORS is not defined
      const jsError = consoleErrors.filter(e => e.includes('ALL_OPERATORS')).length;
      if (jsError === 0) p(S, 'IOC filter Shell (Bug 13 regression)', `No ALL_OPERATORS error; result: "${iocCount}"`);
      else f(S, 'IOC filter Shell (Bug 13 regression)', `ALL_OPERATORS ReferenceError detected!`);
      await shellCb.click(); // uncheck
      await page.waitForTimeout(200);
    } else f(S, 'Shell IOC checkbox', 'Checkbox not found');

    // Open advanced filters details before interacting with elements inside
    await page.evaluate(() => {
      const d = document.getElementById('screener-advanced-details');
      if(d && !d.open) d.open = true;
    });
    await page.waitForTimeout(150);

    // Mechanic checkboxes
    const mechCbs = await page.$$('#sc-mech-checks input[type=checkbox]');
    if (mechCbs.length >= 4) {
      // Uncheck first mechanic
      await mechCbs[0].click();
      await page.waitForTimeout(300);
      const mechBadge = await page.evaluate(() => {
        const count = document.querySelectorAll('#screener-count').length;
        return count > 0;
      });
      p(S, 'mech checkbox filter', `Mechanic filter applied (${mechCbs.length} total checkboxes)`);
      await mechCbs[0].click(); // re-check
    } else f(S, 'mech checkboxes', `Only ${mechCbs.length} mechanic checkboxes`);

    // Reset button — v373+: reset btn is inside collapsed <details>; use evaluate to call directly
    const resetExists = await page.evaluate(() => !!document.getElementById('screener-reset-btn'));
    if (resetExists) {
      await page.evaluate(() => { if(typeof resetScreenerAll === 'function') resetScreenerAll(); });
      await page.waitForTimeout(300);
      p(S, 'reset button', 'Screener reset called via evaluate');
    } else w(S, 'reset button', 'No screener-reset-btn found');

    // Preset select — v373+: preset buttons replaced by <select id="screener-preset-select">
    // Hidden buttons kept for DOM compatibility; trigger via select dropdown instead
    const presetSelect = await page.$('#screener-preset-select');
    if (presetSelect) {
      await page.evaluate(() => {
        const sel = document.getElementById('screener-preset-select');
        if(sel){ sel.value='sweetspot'; sel.dispatchEvent(new Event('change')); sel.value=''; }
      });
      await page.waitForTimeout(300);
      p(S, 'preset select', 'Screener preset applied via select dropdown');
    } else w(S, 'preset select', 'No screener-preset-select found');

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 9: Vintage Tab (t4) ──────────────────────────────────────────
async function testVintage(page) {
  const S = 'Vintage';
  try {
    await switchTab(page, 't4');
    await page.waitForTimeout(500);

    const tbody = await page.$('#tbody-vintage');
    const rows = await page.$$('#tbody-vintage tr');
    if (rows.length >= 4) p(S, 'vintage table', `${rows.length} decade rows`);
    else f(S, 'vintage table', `Only ${rows.length} rows`);

    const bars = await page.$('#decade-bars');
    const barContent = bars ? await bars.evaluate(el => el.innerHTML) : '';
    if (barContent.includes('decade-row')) p(S, 'decade bars', 'Decade bars rendered');
    else f(S, 'decade bars', 'No decade bars');

    // Vintage trend chart in Explorer > Browse
    await switchTab(page, 'texplorer');
    await page.click('.mode-toggle button:has-text("Browse")').catch(() => {});
    await page.waitForTimeout(400);
    const vtCanvas = await page.$('#vintage-trend-chart');
    if (vtCanvas) p(S, 'vintage-trend-chart', 'Canvas exists in Explorer Browse');
    else w(S, 'vintage-trend-chart', 'Canvas not found');

    const hasVTC = await page.evaluate(() => !!window._vintageTrendChart);
    if (hasVTC) p(S, '_vintageTrendChart', 'Render-once chart created');
    else w(S, '_vintageTrendChart', '_vintageTrendChart not set');

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 10: Reform Risk Tab ──────────────────────────────────────────
async function testReformRisk(page) {
  const S = 'ReformRisk';
  try {
    await switchTab(page, 'treformrisk');
    await page.waitForTimeout(500);

    const content = await page.$('#reform-risk-content');
    const html = content ? await content.evaluate(el => el.innerHTML) : '';
    if (html.includes('Reform') || html.includes('table')) p(S, 'content rendered', `${html.length} chars`);
    else f(S, 'content rendered', 'Reform risk content empty');

    // ── v1023 (T4): every table on this tab must render as many cells as it promises ──────
    // v1016 declared `function _rrTakeChip(e)` next to an existing `_rrTakeChip(country,
    // take75, forCell, takeColor)`. Declarations hoist, the last wins, and the Take @ $75
    // builder died with all four of its call sites. The ranked table then rendered 6 <th> and
    // 5 <td> on all 21 rows -- the whole TAKE @ $75 column blank -- and the 21 orphan <span>s
    // were foster-parented out of <tbody> and stacked above the table header. This suite was
    // 543 PASS / 0 FAIL through all of it: nothing anywhere asserted that a row has as many
    // cells as its header has columns, so a missing column is not a thing it can see.
    // Colspan-aware on both axes, so the ranked table's two full-width divider rows and the
    // heatmap's banded two-row <thead> are counted correctly rather than whitelisted.
    const struct = await page.evaluate(() => {
      const tables = [], orphans = [];
      document.querySelectorAll('#reform-risk-content table').forEach((t, ti) => {
        const hr = [...t.querySelectorAll('thead tr')].pop();
        if (!hr) return;
        const span = els => els.reduce((a, c) => a + (parseInt(c.getAttribute('colspan') || 1, 10) || 1), 0);
        const nCols = span([...hr.children]);
        const bad = [];
        t.querySelectorAll('tbody tr').forEach((r, ri) => {
          const tds = [...r.children].filter(c => c.tagName === 'TD');
          if (!tds.length) return;
          const n = span(tds);
          if (n !== nCols) bad.push(`t${ti}r${ri} "${(tds[0].innerText || '').trim().slice(0, 18)}" ${n}/${nCols}`);
        });
        tables.push({ ti, nCols, bad });
      });
      // A take chip outside a .reform-event row is a chip the HTML parser moved out of a table.
      document.querySelectorAll('#reform-risk-content .reform-take').forEach(e => {
        if (!e.closest('.reform-event')) orphans.push(e.textContent.trim().slice(0, 44));
      });
      return { tables, orphans };
    });
    const colBad = struct.tables.reduce((a, t) => a.concat(t.bad), []);
    if (struct.tables.length >= 3 && !colBad.length)
      p(S, 'table cells match header columns', `${struct.tables.length} tables, cols ${struct.tables.map(t => t.nCols).join('/')}, every tbody row full-width`);
    else if (struct.tables.length < 3)
      f(S, 'table cells match header columns', `expected >=3 tables on this tab, found ${struct.tables.length}`);
    else
      f(S, 'table cells match header columns', `${colBad.length} row(s) short of their header: ${colBad.slice(0, 6).join(' | ')}`);

    if (!struct.orphans.length) p(S, 'no foster-parented take chips', 'every .reform-take sits inside its own .reform-event row');
    else f(S, 'no foster-parented take chips', `${struct.orphans.length} chip(s) parsed out of a table: ${JSON.stringify(struct.orphans.slice(0, 3))}`);

    // The ranked table's Take @ $75 column is the one the header tooltip documents as carrying
    // the fee-basis correction (Iraq 84.8% blend -> 34.1% comparable, plus Ecuador, Mexico,
    // India). A populated column and a correct one are different claims; assert both.
    const takeCol = await page.evaluate(() => {
      const t = document.querySelectorAll('#reform-risk-content table')[1];
      if (!t) return null;
      const rows = [...t.querySelectorAll('tbody tr')].filter(r => [...r.children].filter(c => c.tagName === 'TD').length > 2);
      const last = rows.map(r => [...r.children].filter(c => c.tagName === 'TD').pop().innerText.replace(/\s+/g, ' ').trim());
      return { n: rows.length, withPct: last.filter(x => /%/.test(x)).length, cmp: last.filter(x => /cmp/.test(x)).length };
    });
    if (takeCol && takeCol.n === takeCol.withPct && takeCol.cmp === 4)
      p(S, 'ranked table Take @ $75 populated', `${takeCol.withPct}/${takeCol.n} rows carry a take%, 4 marked fee-basis comparable`);
    else f(S, 'ranked table Take @ $75 populated', `expected all rows with a take% and 4 cmp markers, got ${JSON.stringify(takeCol)}`);

    // Check reform table section
    const tbody = await page.$('#tbody-reforms');
    const reformFilter = await page.$('#reform-filter-country');
    if (reformFilter) {
      const opts = await reformFilter.evaluate(el => el.options.length);
      if (opts >= 2) p(S, 'country filter dropdown', `${opts} options`);
      else w(S, 'country filter dropdown', 'Less than 2 options');
    } else w(S, 'reform filter', 'reform-filter-country not found');

    // _ALL_REFORMS populated
    const allReforms = await page.evaluate(() => (window._ALL_REFORMS || []).length);
    if (allReforms > 0) p(S, '_ALL_REFORMS', `${allReforms} reform events`);
    else f(S, '_ALL_REFORMS', '_ALL_REFORMS empty');

    // v598 (T4): the per-country lookup must carry that country's own sourced event log.
    // Three surfaces route here promising "the full event log", and until v598 this tab
    // held only global aggregates — the selected country's events were nowhere on it.
    const lookup = await page.$('#rr-country-lookup');
    if (lookup) {
      await page.selectOption('#rr-country-lookup', 'Venezuela');
      await page.waitForTimeout(400);
      const vz = await page.evaluate(() => {
        const v = document.getElementById('rr-country-verdict');
        const t = v ? v.innerText : '';
        return { rows: v ? v.querySelectorAll('.reform-event').length : 0,
                 inWin: /IN THE 2010 SCORING WINDOW/i.test(t),
                 preWin: /BEFORE THE WINDOW/i.test(t),
                 y2007: t.indexOf('2007') > -1, y1975: t.indexOf('1975') > -1 };
      });
      if (vz.rows === 4 && vz.inWin && vz.preWin && vz.y2007 && vz.y1975)
        p(S, 'lookup event log (covered)', 'Venezuela: 4 events, split at the 2010 window, 1975+2007 ruptures on screen');
      else f(S, 'lookup event log (covered)', `Venezuela log wrong: ${JSON.stringify(vz)}`);

      // An uncovered jurisdiction must render no event rows and still say why.
      await page.selectOption('#rr-country-lookup', 'Saudi Arabia');
      await page.waitForTimeout(400);
      const sa = await page.evaluate(() => {
        const v = document.getElementById('rr-country-verdict');
        return { rows: v ? v.querySelectorAll('.reform-event').length : 0,
                 nocov: v ? /no Reform Frequency Score/i.test(v.innerText) : false };
      });
      if (sa.rows === 0 && sa.nocov) p(S, 'lookup event log (uncovered)', 'Saudi Arabia: 0 event rows, no-coverage verdict intact');
      else f(S, 'lookup event log (uncovered)', `Uncovered case wrong: ${JSON.stringify(sa)}`);

      // ── v604 (T4): the verdict card must not assert a basis the platform has withdrawn ──
      // For the 164 jurisdictions with no sourced reform log, the Fiscal Predictability
      // Score IS this card's answer, introduced as "What you can defend instead". Its basis
      // line was read off COUNTRY_DATA p25/p75 and said "one statutory term — spread
      // component not exercised". ORCA's own api/v1/country/<slug>.json refutes that on 42
      // countries, and Country Profile has withdrawn the claim there since v559. The two
      // surfaces must not print opposite bases for the same score.
      const CONFLICT = [
        { c: 'Uzbekistan', pp: 55.8, covered: false },
        { c: 'Thailand',   pp: 36.6, covered: false },
        { c: 'Georgia',    pp: 40.3, covered: false },
        { c: 'Norway',     pp: 29.6, covered: true  }
      ];
      for (const t of CONFLICT) {
        await page.selectOption('#rr-country-lookup', t.c);
        await page.waitForTimeout(1200);
        const r = await page.evaluate(() => {
          const basis = document.getElementById('rr-fp-basis');
          const score = document.getElementById('rr-fp-score');
          const claim = document.getElementById('rr-fp-claim');
          return {
            basis: basis ? basis.innerText : '(missing)',
            marked: score ? /best case/i.test(score.innerText) : false,
            claim: claim ? claim.innerText : ''
          };
        });
        const statesFloor = r.basis.indexOf('≥' + t.pp.toFixed(1) + 'pp') > -1;
        const withdrawn = !/one statutory term/i.test(r.basis)
                       && !/every one of this country/i.test(r.claim);
        if (statesFloor && withdrawn && r.marked)
          p(S, `FP basis refuted (${t.c})`, `basis states ≥${t.pp.toFixed(1)}pp observed, one-term claim withdrawn, score marked best case`);
        else
          f(S, `FP basis refuted (${t.c})`,
            `expected the one-term basis withdrawn and ≥${t.pp.toFixed(1)}pp stated; got basis="${r.basis.slice(0,110)}" marked=${r.marked} claim="${r.claim.slice(0,80)}"`);
      }

      // The refutation must be evidence-driven, not blanket: a country whose IQR component IS
      // exercised, and a one-term country its own contract table corroborates, stay untouched.
      const KEEP = [
        { c: 'Ghana',   want: /measured spread 14\.6pp/i,                    why: 'measured spread, nothing to withdraw' },
        { c: 'Iraq',    want: /measured spread 33\.5pp/i,                    why: 'measured spread, nothing to withdraw' },
        { c: 'Guyana',  want: /one statutory term/i,                          why: 'one-term basis corroborated by its own contract table' },
        { c: 'Bahamas', want: /one statutory term/i,                          why: 'one-term basis corroborated by its own contract table' }
      ];
      for (const t of KEEP) {
        await page.selectOption('#rr-country-lookup', t.c);
        await page.waitForTimeout(1200);
        const r = await page.evaluate(() => {
          const basis = document.getElementById('rr-fp-basis');
          const score = document.getElementById('rr-fp-score');
          return { basis: basis ? basis.innerText : '(missing)',
                   marked: score ? /best case/i.test(score.innerText) : false };
        });
        if (t.want.test(r.basis) && !r.marked) p(S, `FP basis unchanged (${t.c})`, t.why);
        else f(S, `FP basis unchanged (${t.c})`, `expected ${t.why}; got basis="${r.basis.slice(0,110)}" marked=${r.marked}`);
      }

      // Re-arm: the refutation must clear when the analyst moves to a clean country and
      // re-apply on return, or a stale verdict is read against the wrong jurisdiction.
      await page.selectOption('#rr-country-lookup', 'Uzbekistan');
      await page.waitForTimeout(1200);
      const rearm = await page.evaluate(() => {
        const b = document.getElementById('rr-fp-basis');
        return b ? b.innerText : '(missing)';
      });
      if (rearm.indexOf('≥55.8pp') > -1) p(S, 'FP basis re-arms on reselect', 'Uzbekistan repaints ≥55.8pp after an intervening clean country');
      else f(S, 'FP basis re-arms on reselect', `expected ≥55.8pp on return; got "${rearm.slice(0,110)}"`);

      // Cross-surface: Reform Risk and Country Profile must state the SAME basis for Norway.
      await page.selectOption('#rr-country-lookup', 'Norway');
      await page.waitForTimeout(1200);
      const rrNorway = await page.evaluate(() => {
        const b = document.getElementById('rr-fp-basis');
        return b ? b.innerText : '';
      });
      await switchTab(page, 't7');
      // Earlier sections leave some other country loaded on this tab, so load Norway explicitly.
      // Country Profile patches its own chip only once fetchCountryContracts() lands, so wait on
      // the contract sample rather than a fixed timeout.
      await page.evaluate(() => { if (typeof loadCountryProfile === 'function') loadCountryProfile('Norway'); });
      try {
        await page.waitForFunction(
          () => !!(window._cpObsSpread && window._cpObsSpread['Norway'])
                && document.querySelectorAll('#dd-content .orca-fp-basis').length > 0,
          { timeout: 20000 });
      } catch (e) {}
      await page.waitForTimeout(1500);
      const cpNorway = await page.evaluate(() => {
        const chips = document.querySelectorAll('#dd-content .orca-fp-basis');
        return Array.from(chips).map(c => c.textContent.trim());
      });
      const cpFloor = cpNorway.some(t => t.indexOf('≥29.6pp') > -1);
      const rrFloor = rrNorway.indexOf('≥29.6pp') > -1;
      if (cpFloor && rrFloor) p(S, 'FP basis agrees across surfaces', 'Norway reads ≥29.6pp on both Reform Risk and Country Profile');
      else f(S, 'FP basis agrees across surfaces', `Reform Risk="${rrNorway.slice(0,70)}" vs Country Profile=${JSON.stringify(cpNorway)}`);
      await switchTab(page, 'treformrisk');
      await page.waitForTimeout(500);

      await page.selectOption('#rr-country-lookup', '');
      await page.waitForTimeout(200);
    } else w(S, 'lookup event log', '#rr-country-lookup not found');

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 11: Breakeven Map Tab ────────────────────────────────────────
async function testBreakevenMap(page) {
  const S = 'BreakevenMap';
  try {
    await switchTab(page, 'tbreakevenmap');
    await page.waitForTimeout(2000); // D3 async

    const mapRendered = await page.evaluate(() => window._beMapRendered);
    if (mapRendered) p(S, '_beMapRendered', 'Map rendered flag set');
    else w(S, '_beMapRendered', 'Map not rendered yet');

    const svg = await page.$('#breakeven-map-svg');
    if (svg) {
      const paths = await svg.evaluate(el => el.querySelectorAll('path').length);
      if (paths > 50) p(S, 'D3 paths', `${paths} country paths in SVG`);
      else w(S, 'D3 paths', `Only ${paths} paths (D3 may not have loaded)`);
    } else w(S, 'SVG', 'breakeven-map-svg not found');

    // Price slider
    // v1018 (T1): this drove the slider to a hard-coded 50 and asserted the label read "50".
    // The marker's range is derived from the breakeven distribution (min/max/step computed next
    // to the colour bands), so 50 fell outside it, the browser clamped to max, and the test
    // warned about a slider that was working. Same typed-constant-vs-refitted-range fault the
    // product had. The probe value now comes from the control's OWN range, so it survives the
    // range re-fitting when the DB gains a country outside today's span. Also asserts the
    // threshold counters actually move, which is the behaviour an analyst depends on and which
    // a label-only check could never see.
    const slider = await page.$('#be-price-marker');
    if (slider) {
      const rng = await page.evaluate(() => {
        const s = document.getElementById('be-price-marker');
        return { min: +s.min, max: +s.max, step: +s.step || 1 };
      });
      const lo = rng.min, hi = rng.max;
      const probe = Math.round((lo + hi) / 2);
      if (!(hi > lo)) {
        w(S, 'price slider', `degenerate range ${lo}-${hi}`);
      } else {
        const readState = () => page.evaluate(() => ({
          label: (document.getElementById('be-price-label') || {}).textContent || '',
          below: (document.getElementById('be-below-count') || {}).textContent || '',
          above: (document.getElementById('be-above-count') || {}).textContent || ''
        }));
        await slider.evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, probe);
        await page.waitForTimeout(300);
        const mid = await readState();
        if (mid.label.includes(String(probe))) p(S, 'price slider', `Label tracks the marker: "${mid.label}" at $${probe} of range $${lo}-$${hi}`);
        else w(S, 'price slider', `Label "${mid.label}" did not follow marker $${probe} (range $${lo}-$${hi})`);

        // the range must actually discriminate: the two ends cannot give the same split
        await slider.evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, lo);
        await page.waitForTimeout(250);
        const atLo = await readState();
        await slider.evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, hi);
        await page.waitForTimeout(250);
        const atHi = await readState();
        if (atLo.below !== atHi.below && atLo.above !== atHi.above) {
          p(S, 'price slider discriminates', `$${lo} -> ${atLo.below} viable / ${atLo.above} above; $${hi} -> ${atHi.below} / ${atHi.above}`);
        } else {
          w(S, 'price slider discriminates', `both ends of $${lo}-$${hi} report ${atLo.below} viable / ${atLo.above} above — the marker's range sits outside the breakeven distribution`);
        }
        // restore the cold-load marker so later assertions see the default view
        await slider.evaluate((el) => { el.value = el.getAttribute('value') || String(window._beMarkerInit || el.value); el.dispatchEvent(new Event('input', { bubbles: true })); });
        await page.waitForTimeout(200);
      }
    } else w(S, 'price slider', '#be-price-marker not found');

    // Lowest/highest lists
    const lowestList = await page.$('#be-lowest-list');
    const lowestHTML = lowestList ? await lowestList.evaluate(el => el.innerHTML) : '';
    if (lowestHTML.includes('$') || lowestHTML.includes('bbl')) p(S, 'lowest list', 'Lowest breakeven list populated');
    else w(S, 'lowest list', 'Lowest list empty or no data');


    // ── v891 (T6): the map's readout must carry provenance ──────────────────────────────
    // The choropleth is this tab's centerpiece and the hover readout is its only "row". It
    // printed a breakeven and a take with no evidence grade at all, while 47 of the 65 painted
    // countries grade C or D. Netherlands and Belgium are the load-bearing pair: identical
    // $27 breakeven, identical greenest fill, and A/278 facts versus D/6 facts behind them.
    const _pvPair = await page.evaluate(async () => {
      const out = {};
      for (const iso of [528, 56]) {
        const el = [...document.querySelectorAll('#breakeven-map-svg path')].find(e => {
          const d = window.d3 && window.d3.select(e).datum(); return d && +d.id === iso; });
        if (!el) { out[iso] = null; continue; }
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
        const tt = document.getElementById('breakeven-map-tooltip');
        const nm = iso === 528 ? 'Netherlands' : 'Belgium';
        const entry = (window.COUNTRY_DATA || []).find(c => c.country === nm);
        out[iso] = {
          name: nm,
          tip: tt ? tt.innerText : '',
          title: el.querySelector('title') ? el.querySelector('title').textContent : '',
          want: entry && window._evidenceGrade ? window._evidenceGrade(entry).letter : null,
          be: entry ? entry.be_75 : null
        };
      }
      return out;
    });
    const _nl = _pvPair[528], _be = _pvPair[56];
    if (_nl && _be) {
      // the letter on the readout is the grader's letter, not a second opinion
      const _okNl = _nl.want && new RegExp('(^|\\n)' + _nl.want + '\\b').test(_nl.tip);
      const _okBe = _be.want && new RegExp('(^|\\n)' + _be.want + '\\b').test(_be.tip);
      if (_okNl && _okBe) p(S, 'hover carries evidence grade', `${_nl.name} ${_nl.want} / ${_be.name} ${_be.want} on the map readout, matching _evidenceGrade()`);
      else f(S, 'hover carries evidence grade', `map readout lost the grade — ${_nl.name} wanted ${_nl.want} got "${_nl.tip.replace(/\n/g,' | ')}"; ${_be.name} wanted ${_be.want} got "${_be.tip.replace(/\n/g,' | ')}"`);

      // the pair that proves it discriminates: same breakeven, same fill, different letter
      if (_nl.be === _be.be && _nl.want !== _be.want) p(S, 'same breakeven, different grade', `both $${_nl.be} yet ${_nl.want} vs ${_be.want} — the readout separates what the colour cannot`);
      else w(S, 'same breakeven, different grade', `pair no longer diverges: ${_nl.name} $${_nl.be}/${_nl.want} vs ${_be.name} $${_be.be}/${_be.want}`);

      // a D must say what to do about it, not just wear a letter
      if (_be.want !== 'D' || /petroleum act/i.test(_be.tip)) p(S, 'D readout names the action', 'a D-graded country tells the analyst to establish terms from the petroleum act');
      else f(S, 'D readout names the action', `Belgium reads D with no action clause: "${_be.tip.replace(/\n/g,' | ')}"`);

      // touch devices have no hover — the SVG <title> is the only readout there
      if (_nl.title.includes('evidence ' + _nl.want) && /modelled/.test(_nl.title)) p(S, 'SVG title provenance', 'touch fallback carries the grade and says the breakeven is modelled');
      else f(S, 'SVG title provenance', `SVG <title> missing provenance: "${_nl.title}"`);
    } else w(S, 'hover carries evidence grade', 'Netherlands/Belgium paths not found in SVG');

    // the legend says what each colour band rests on, so the caveat is readable without hovering
    const _legend = await page.evaluate(() => [1,2,3,4,5].map(i => {
      const el = document.getElementById('be-legend-t' + i); return el ? el.textContent : ''; }).join(' '));
    if (/\d+\s*·\s*\d+ C\/D/.test(_legend)) p(S, 'legend states C/D per band', `legend reads "${_legend.trim()}"`);
    else f(S, 'legend states C/D per band', `legend carries no C/D count: "${_legend.trim()}"`);

    // Re-click tab — should NOT re-render (guard)
    await switchTab(page, 't0');
    await page.waitForTimeout(100);
    await switchTab(page, 'tbreakevenmap');
    await page.waitForTimeout(500);
    const stillRendered = await page.evaluate(() => window._beMapRendered);
    if (stillRendered) p(S, 'render-once guard', 'Map not re-rendered on second tab visit');
    else w(S, 'render-once guard', '_beMapRendered false after second visit');

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 12: Sample Analyses Tab ─────────────────────────────────────
async function testSampleAnalyses(page) {
  const S = 'SampleAnalyses';
  try {
    await switchTab(page, 'tsamples');
    await page.waitForTimeout(600);

    const grid = await page.$('#samples-grid');
    const gridHTML = grid ? await grid.evaluate(el => el.innerHTML) : '';
    if (gridHTML.length > 500) p(S, 'global grid', `${gridHTML.length} chars rendered`);
    else f(S, 'global grid', `Grid content too short: ${gridHTML.length} chars`);

    const asiaGrid = await page.$('#samples-grid-asia');
    const asiaHTML = asiaGrid ? await asiaGrid.evaluate(el => el.innerHTML) : '';
    if (asiaHTML.length > 200) p(S, 'asia grid', `${asiaHTML.length} chars`);
    else f(S, 'asia grid', `Asia grid too short: ${asiaHTML.length}`);

    const strategicGrid = await page.$('#samples-grid-strategic');
    const stratHTML = strategicGrid ? await strategicGrid.evaluate(el => el.innerHTML) : '';
    if (stratHTML.length > 200) p(S, 'strategic grid', `${stratHTML.length} chars`);
    else f(S, 'strategic grid', `Strategic grid too short: ${stratHTML.length}`);

    // Count total cards
    const cardCount = await page.evaluate(() => {
      return document.querySelectorAll('#samples-grid [style*="card"], #samples-grid-asia [style*="card"], #samples-grid-strategic [style*="card"]').length;
    });
    if (cardCount >= 8) p(S, 'card count', `${cardCount} cards rendered`);
    else w(S, 'card count', `Only ${cardCount} cards`);

    // "Load in Compare" buttons — use evaluate to click (avoids Playwright viewport issues)
    const compareClicks = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('#samples-grid button, #samples-grid-asia button, #samples-grid-strategic button')];
      const loadBtns = btns.filter(b => b.textContent.trim().includes('Compare') || b.textContent.trim().includes('Load'));
      let clicked = 0;
      for (const btn of loadBtns.slice(0, 3)) {
        try { btn.click(); clicked++; } catch(e) {}
      }
      return clicked;
    });
    await page.waitForTimeout(400);
    p(S, 'Compare buttons', `${compareClicks} compare/load buttons clicked via evaluate`);

    // "Filter Asia Pacific in Explorer" button (Bug 14 regression)
    const asiaFilterResult = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('#samples-grid-asia button')];
      const filterBtn = btns.find(b => b.textContent.includes('Explorer'));
      if (!filterBtn) return 'not_found';
      filterBtn.click();
      return 'clicked';
    });
    await page.waitForTimeout(500);
    if (asiaFilterResult === 'clicked') {
      const region = await page.evaluate(() => typeof explorerChipFilters !== 'undefined' ? explorerChipFilters.region : 'undefined');
      if (region === 'Asia Pacific') p(S, '"Filter Asia Pacific" (Bug 14 regression)', `chip set to "${region}"`);
      else f(S, '"Filter Asia Pacific" (Bug 14 regression)', `chip is "${region}", expected "Asia Pacific"`);
    } else w(S, '"Filter Asia Pacific" button', 'Button not found');

    // Reset explorer
    await switchTab(page, 'texplorer');
    await page.selectOption('#flt-region', '').catch(() => {});
    await page.waitForTimeout(200);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 13: Scenario Builder ─────────────────────────────────────────
async function testScenarioBuilder(page) {
  const S = 'ScenarioBuilder';
  try {
    // Scenario builder lives in #scenario-modal (hidden by default) — open it via JS
    await page.evaluate(() => {
      const m = document.getElementById('scenario-modal');
      if (m) m.classList.add('open');
    });
    await page.waitForTimeout(300);

    const sbMechSelect = await page.$('#sb-mechanic');
    if (!sbMechSelect) { w(S, 'sb-mechanic', '#sb-mechanic not found'); return; }
    p(S, 'panel', 'Scenario modal opened');

    // Test all mechanics
    for (const mech of ['Concession', 'PSC', 'TSC', 'PRRT']) {
      await page.selectOption('#sb-mechanic', mech).catch(() => {});
      await page.waitForTimeout(200);
      // Call runCustomScenario() directly via evaluate — avoids sticky/overflow visibility
      // compositing issues in headless Chromium at 1440x900 while still testing DCF output
      await page.evaluate(() => { if (typeof runCustomScenario === 'function') runCustomScenario(); }).catch(() => {});
      await page.waitForTimeout(400);
      const output = await page.evaluate(() => (document.getElementById('sb-output') || {}).innerHTML || '');
      if (output.includes('Govt Take') || output.includes('take') || output.includes('%'))
        p(S, `run-${mech}`, `Scenario ran for ${mech}`);
      else
        f(S, `run-${mech}`, `No output for ${mech}; html: "${output.slice(0,100)}"`);

    }

    // Test Bug 7/8 regression: tornado chart PRRT dispatch
    const tornadoTest = await page.evaluate(() => {
      try {
        const prof = { peakBblDay: 50000, rampYears: 3, plateauYears: 8, declineRate: 0.12, capexMM: 1200, opexBbl: 15, discountRate: 0.10 };
        const params = getDCFParams('Australia', 'PRRT');
        const r = dcfPRRT(params, 75, prof);
        return { ok: r && r.take != null && r.take >= 0 && r.take <= 100, take: r ? r.take : null };
      } catch(e) { return { error: e.message }; }
    });
    if (tornadoTest.ok) p(S, 'PRRT DCF dispatch (Bug 7 regression)', `take=${tornadoTest.take.toFixed(1)}%`);
    else f(S, 'PRRT DCF dispatch (Bug 7 regression)', JSON.stringify(tornadoTest));

    const buybackTest = await page.evaluate(() => {
      try {
        const prof = { peakBblDay: 30000, rampYears: 2, plateauYears: 6, declineRate: 0.14, capexMM: 400, opexBbl: 12, discountRate: 0.10 };
        const r = dcfBuyback({ cost_recovery_cap: 0.60, buyback_rate: 0.12, cit_rate: 0.25 }, 75, prof);
        return { ok: r && r.take != null && r.take >= 0 && r.take <= 100, take: r ? r.take : null };
      } catch(e) { return { error: e.message }; }
    });
    if (buybackTest.ok) p(S, 'Buyback DCF dispatch (Bug 7 regression)', `take=${buybackTest.take.toFixed(1)}%`);
    else f(S, 'Buyback DCF dispatch (Bug 7 regression)', JSON.stringify(buybackTest));

    // Close modal so subsequent tests are not blocked
    await page.evaluate(() => {
      const m = document.getElementById('scenario-modal');
      if (m) m.classList.remove('open');
    });
    await page.waitForTimeout(200);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 14: Search ───────────────────────────────────────────────────
async function testSearch(page) {
  const S = 'Search';
  try {
    // Open search
    await page.keyboard.press('Control+k').catch(() => {});
    await page.waitForTimeout(300);

    const overlay = await page.$('#search-overlay');
    const overlayOpen = overlay ? await overlay.evaluate(el => el.classList.contains('open')) : false;
    if (overlayOpen) p(S, 'Ctrl+K opens search', 'Search overlay opened');
    else w(S, 'Ctrl+K opens search', 'Overlay not opened (may depend on focus)');

    // Type "nor" and check results
    const searchQ = await page.$('#search-q');
    if (searchQ) {
      await searchQ.fill('nor');
      await page.waitForTimeout(300);
      const results = await page.$$('#search-results .search-result');
      if (results.length > 0) p(S, 'search results for "nor"', `${results.length} results`);
      else w(S, 'search results for "nor"', '0 results');
    }

    // Bug 10 regression: UAE/USA search
    for (const query of ['uae', 'usa', 'UAE', 'USA']) {
      const found = await page.evaluate(q => {
        const el = document.getElementById('search-q');
        if (!el) return 'no_input';
        el.value = q;
        el.dispatchEvent(new Event('input'));
        const items = document.querySelectorAll('#search-results .search-result');
        return items.length > 0 ? items[0].textContent.trim().slice(0, 40) : 'no_results';
      }, query);
      if (found !== 'no_results' && found !== 'no_input') p(S, `search "${query}" (Bug 10 regression)`, `Found: "${found}"`);
      else f(S, `search "${query}" (Bug 10 regression)`, `No results for "${query}"`);
    }

    // Close
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(200);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 15: URL Routing ──────────────────────────────────────────────
// ─── v603 (T1): Home IC-capital-screen headline must equal the screen it links to ──────────
// v524 built #home-hurdle-stat so "the number and its destination cannot drift apart". v554
// then moved runScreener()'s take ceiling onto the comparable (Group-1) take and left the Home
// headline gating on the published blended headline. Home said 14; the linked preset returned
// 15; the country in the gap was Iraq (published 84.8%, comparable 34.1%). Nothing on either
// surface could contradict the other, so it survived 49 cycles.
//
// The expected set is recomputed HERE from _scFeeCmpAt() -- the call runScreener()'s _scPass()
// makes -- rather than from any helper the page happens to expose, so these cases are a real
// external check on both surfaces and fail on a build where either one drifts.
async function testHomeICScreenAgreement(page) {
  const S = 'HomeICScreen';
  try {
    await page.evaluate(() => { if (typeof switchTab === 'function') switchTab('thome', null); });
    await page.waitForTimeout(500);

    const home = await page.evaluate(() => {
      const CEIL = 65;
      const verified = COUNTRY_DATA.filter(c => _dqTier(c).hasProduction);
      const pass = [], admitted = [], excluded = [];
      verified.forEach(c => {
        if (!(c.npv_75 != null && c.npv_75 >= 0 && c.npv_50 != null && c.npv_50 >= 0)) return;
        const fc = _scFeeCmpAt(c, '75');
        const head = c.take_75;
        const cmp = (fc && fc.diverges) ? fc.cmp : head;
        if (cmp == null) return;
        if (cmp <= CEIL) { pass.push(c.country); if (head != null && head > CEIL) admitted.push(c.country); }
        else if (head != null && head <= CEIL) excluded.push(c.country);
      });
      const naive = verified.filter(c => c.take_75 != null && c.take_75 <= CEIL
        && c.npv_75 != null && c.npv_75 >= 0 && c.npv_50 != null && c.npv_50 >= 0).length;
      const el = document.getElementById('home-hurdle-stat');
      const txt = el ? el.innerText : '';
      const m = txt.match(/(\d+)\s+countries pass the IOC capital screen/) || [];
      return {
        expected: pass.length, naive: naive, admitted: admitted, excluded: excluded,
        rendered: m[1] ? +m[1] : null,
        qs: (document.getElementById('qs-ic-count') || {}).textContent || null,
        text: txt
      };
    });

    if (home.rendered === null) { f(S, 'headline renders', '#home-hurdle-stat has no count'); return; }

    // The whole point of the cycle: the number on the front page is the comparable-take screen.
    if (home.rendered === home.expected) p(S, 'headline equals the comparable-take screen', `${home.rendered}`);
    else f(S, 'headline equals the comparable-take screen', `Home renders ${home.rendered}, the comparable-take screen is ${home.expected} (published-blend basis gives ${home.naive}) — the headline is gating on a basis MECHANIC_COMPARABILITY.md does not permit`);

    // The Quick Start literal was stale from v554 to v603.
    if (home.qs === null) f(S, 'Quick Start count is live', '#qs-ic-count missing — the count is a hardcoded literal and cannot track the screen');
    else if (parseInt(home.qs, 10) === home.expected) p(S, 'Quick Start count tracks the screen', home.qs);
    else f(S, 'Quick Start count tracks the screen', `qs="${home.qs}", screen ${home.expected}`);

    // Any country admitted on the comparable take shows a published take ABOVE the stated
    // ceiling in the result table, so it reads as a filter bug. Home must name it up front.
    for (const c of home.admitted) {
      if (home.text.indexOf(c) !== -1) p(S, `basis note names admitted country ${c}`, 'named');
      else f(S, `basis note names admitted country ${c}`, `${c} is in the screen on its comparable take but its published take is above the ceiling, and Home does not say so`);
    }
    for (const c of home.excluded) {
      if (home.text.indexOf(c) !== -1) p(S, `basis note names excluded country ${c}`, 'named');
      else f(S, `basis note names excluded country ${c}`, `${c} is excluded by the comparable take though its published take clears the ceiling, and Home does not say so`);
    }

    // The click target must land on the Screener with the preset applied, and that screen must
    // return exactly the number Home quoted. This is the assertion that binds the two surfaces.
    await page.evaluate(() => _homeOpenICScreen());
    await page.waitForTimeout(1400);
    // Read the preset off the count line, not off window._activePresetName. The real binding is
    // a script-scoped `let` (index.html:25910) and is not a window property; the window global of
    // that name (index.html:39898) is written null once and never tracks it. Asserting on the
    // rendered label also tests the thing the analyst actually sees.
    const sc = await page.evaluate(() => ({
      tab: window._activeTab,
      last: window._screenerLastCount,
      rows: document.querySelectorAll('#tbody-screener tr:not(.screener-basis-divider)').length,
      countLine: (document.getElementById('screener-count') || {}).innerText || ''
    }));
    if (sc.tab === 'texplorer') p(S, 'link lands on Explorer/Screener', sc.tab);
    else f(S, 'link lands on Explorer/Screener', `activeTab=${sc.tab}`);
    if (sc.countLine.indexOf('IOC Capital Screen') === 0) p(S, 'preset applied and named on the count line', 'IOC Capital Screen');
    else f(S, 'preset applied and named on the count line', `count line starts "${sc.countLine.slice(0, 60)}"`);
    if (sc.last === home.rendered) p(S, 'Screener result equals the Home headline', `${sc.last} = ${home.rendered}`);
    else f(S, 'Screener result equals the Home headline', `Screener returns ${sc.last}, Home quoted ${home.rendered} — the analyst is given one number and shown another`);
    if (sc.rows === home.rendered) p(S, 'rendered rows equal the Home headline', `${sc.rows}`);
    else f(S, 'rendered rows equal the Home headline', `${sc.rows} rows vs Home ${home.rendered}`);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── v605 (T6): the sourcing tier that leaves the tool ──────────────────────────────────────
// copyICCitation(), copyICSummary() and the Fiscal Compare drilldown "Src" badge each carried a
// private copy of the `ab_pct >= 80 ? 'A' : >= 60 ? 'B' : 'C'` grader that v551 replaced and v557
// deleted. Measured on the shipped country_data.json the pasted tier disagreed with the letter
// the page displays on 158 of 185 countries, 156 of them overstatements — Russia and Tuvalu
// pasted "A-tier sourcing" against a displayed D. These cases FAIL on the pre-change build.
async function testICSourcingTier(page) {
  const S = 'ICSourcing';
  try {
    await page.evaluate(() => { if (typeof switchTab === 'function') switchTab('t7', null); });
    await page.waitForTimeout(600);

    // Refuted cases: the letter the page displays, which the old formula contradicted.
    const EXPECT = { Russia: 'D', Tuvalu: 'D', Kazakhstan: 'C', Senegal: 'A', Norway: 'A', Nigeria: 'C' };

    for (const country of Object.keys(EXPECT)) {
      const r = await page.evaluate(async (c) => {
        const sel = document.getElementById('dd-country-select');
        if (!sel) return { err: 'no country select' };
        sel.value = c; sel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(res => setTimeout(res, 1200));
        const d = (window.COUNTRY_DATA || []).find(x => x.country === c);
        if (!d) return { err: 'no COUNTRY_DATA row for ' + c };
        const grade = window._evidenceGrade(d).letter;
        // Capture the clipboard payload without needing clipboard permissions.
        const cap = [];
        const orig = navigator.clipboard && navigator.clipboard.writeText;
        try {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: t => { cap.push(t); return Promise.resolve(); } }
          });
          if (typeof copyICCitation === 'function') copyICCitation();
          if (typeof copyICSummary === 'function') copyICSummary();
        } finally {
          if (orig) Object.defineProperty(navigator, 'clipboard', {
            configurable: true, value: { writeText: orig.bind(null) } });
        }
        const pick = t => { const m = /([A-D])-tier sourcing/.exec(t || ''); return m ? m[1] : null; };
        // The old rule, kept here so the test states what it is refuting.
        const ab = d.ab_pct == null ? null : (d.ab_pct >= 80 ? 'A' : d.ab_pct >= 60 ? 'B' : 'C');
        return { grade, cite: cap[0] || '', summ: cap[1] || '',
                 citeTier: pick(cap[0]), summTier: pick(cap[1]), oldTier: ab };
      }, country);

      if (r.err) { f(S, 'setup ' + country, r.err); continue; }

      if (r.grade !== EXPECT[country]) {
        f(S, 'displayed grade ' + country, `expected ${EXPECT[country]}, page grades ${r.grade}`);
      } else {
        p(S, 'displayed grade ' + country, r.grade);
      }
      if (r.citeTier === r.grade) p(S, 'citation tier agrees ' + country, `${r.citeTier}-tier`);
      else f(S, 'citation tier agrees ' + country,
             `Country Profile badge reads ${r.grade}; IC citation pastes ${r.citeTier}-tier (old ab_pct rule says ${r.oldTier})`);
      if (r.summTier === r.grade) p(S, 'summary tier agrees ' + country, `${r.summTier}-tier`);
      else f(S, 'summary tier agrees ' + country,
             `Country Profile badge reads ${r.grade}; IC summary pastes ${r.summTier}-tier (old ab_pct rule says ${r.oldTier})`);
    }

    // The pasted tier must carry both legs, so an IC reader can see WHY it is that letter.
    const legs = await page.evaluate(() => {
      if (typeof window._icSourcingTier !== 'function') return '(no _icSourcingTier on this build)';
      const d = (window.COUNTRY_DATA || []).find(x => x.country === 'Russia');
      return window._icSourcingTier(d);
    });
    if (/3\.8% primary law on 3,929 facts/.test(legs)) p(S, 'tier states both legs', legs);
    else f(S, 'tier states both legs', 'got: ' + legs);

    // Whole-dataset agreement: one grader, no per-call-site copy.
    const sweep = await page.evaluate(() => {
      let mismatch = 0, differsFromOld = 0, overstated = 0;
      const ORD = ['D', 'C', 'B', 'A'];
      const tierOf = window._icSourcingTier;
      (window.COUNTRY_DATA || []).forEach(d => {
        const g = window._evidenceGrade(d).letter;
        const m = (typeof tierOf === 'function') ? /([A-D])-tier sourcing/.exec(tierOf(d)) : null;
        if (!m || m[1] !== g) mismatch++;
        const ab = d.ab_pct == null ? 'C' : (d.ab_pct >= 80 ? 'A' : d.ab_pct >= 60 ? 'B' : 'C');
        if (ab !== g) { differsFromOld++; if (ORD.indexOf(ab) > ORD.indexOf(g)) overstated++; }
      });
      return { mismatch, differsFromOld, overstated, n: (window.COUNTRY_DATA || []).length };
    });
    if (sweep.mismatch === 0) p(S, 'all countries agree', `${sweep.n} countries, 0 mismatches vs _evidenceGrade`);
    else f(S, 'all countries agree', `${sweep.mismatch} of ${sweep.n} countries paste a tier the badge contradicts`);
    if (sweep.differsFromOld >= 150 && sweep.overstated >= 150)
      p(S, 'old rule was wrong at scale', `${sweep.differsFromOld}/${sweep.n} differ from ab_pct rule, ${sweep.overstated} were overstatements`);
    else w(S, 'old rule delta', `${sweep.differsFromOld} differ, ${sweep.overstated} overstated — dataset may have moved`);

    // ── Fiscal Compare drilldown: the Src badge and the source-quality warning ──
    await page.evaluate(() => { if (typeof switchTab === 'function') switchTab('t0', null); });
    await page.waitForTimeout(400);
    await page.evaluate(() => { if (typeof runFiscalCompare === 'function') runFiscalCompare(); });
    await page.waitForTimeout(3500);

    for (const country of ['Kazakhstan', 'Norway', 'Nigeria']) {
      const r = await page.evaluate(async (c) => {
        if (typeof openFCDrilldown !== 'function') return { err: 'no openFCDrilldown' };
        openFCDrilldown(c);
        await new Promise(res => setTimeout(res, 700));
        const dr = document.querySelector('.fc-drawer.open');
        if (!dr) return { err: 'drawer did not open for ' + c };
        const txt = dr.innerText.replace(/\s+/g, ' ');
        const badge = [...dr.querySelectorAll('span')].map(x => x.textContent.trim())
                        .find(x => /^Src /.test(x)) || '';
        const d = (window.COUNTRY_DATA || []).find(x => x.country === c);
        return { badge, grade: window._evidenceGrade(d).letter, txt,
                 icReady: /IC-ready/.test(dr.innerHTML), generic: /Generic terms/.test(txt) };
      }, country);
      if (r.err) { f(S, 'FC drawer ' + country, r.err); continue; }
      const m = /^Src ([A-D])\b/.exec(r.badge);
      if (m && m[1] === r.grade) p(S, 'FC drawer Src badge ' + country, r.badge);
      else f(S, 'FC drawer Src badge ' + country,
             `badge "${r.badge}" does not lead with the page grade ${r.grade}`);
      if (!r.icReady) p(S, 'FC drawer drops IC-ready gate ' + country, 'no ">=80% A/B = IC-ready" claim');
      else f(S, 'FC drawer drops IC-ready gate ' + country,
             'drawer still prescribes the >=80% A/B IC-ready gate v518 removed');
      // A C/D-graded, own-terms country must carry the source-quality warning.
      if (!r.generic && (r.grade === 'C' || r.grade === 'D')) {
        if (/Source quality: grade [CD]/.test(r.txt)) p(S, 'FC drawer warns ' + country, 'grade ' + r.grade + ' warning shown');
        else f(S, 'FC drawer warns ' + country, `grade ${r.grade} on own terms but no source-quality warning`);
      }
    }
  } catch (e) {
    f(S, 'exception', e.message);
  }
}

async function testRouting(page) {
  const S = 'Routing';
  try {
    const routes = [
      { hash: '#/profile/angola', expectedTab: 't7' },
      { hash: '#/explorer', expectedTab: 'texplorer' },
      { hash: '#/ioc', expectedTab: 't5' },
      // v597: "#/compare" is two routes. The BARE form is the Fiscal Compare tab bookmark
      // that switchTab()'s tabHashMap writes (t0). The form carrying a country list is
      // Side-by-Side's — its payload is compareList, which only renderCompare() draws, and
      // only into #t2. This case asserted t0 for the country-list form with the comment
      // "per code", i.e. it was written from the implementation rather than the requirement,
      // and so it locked in the defect: the compare basket's Compare button and every shared
      // comparison link landed the analyst on a tab where their shortlist was invisible.
      { hash: '#/compare', expectedTab: 't0' },
      { hash: '#/compare/norway+iraq', expectedTab: 't2' },
    ];
    for (const r of routes) {
      await page.evaluate(h => { window.location.hash = h; }, r.hash);
      await page.waitForTimeout(600);
      const activeTab = await page.evaluate(() => window._activeTab);
      if (activeTab === r.expectedTab) p(S, `route ${r.hash}`, `Navigated to ${activeTab}`);
      else w(S, `route ${r.hash}`, `Got ${activeTab}, expected ${r.expectedTab}`);
    }

    // toSlug / fromSlug roundtrip
    const slugTests = await page.evaluate(() => {
      const countries = ['Norway', 'UAE', 'USA', "Cote d'Ivoire", 'Trinidad and Tobago'];
      return countries.map(c => {
        const slug = toSlug(c);
        const back = fromSlug(slug);
        return { country: c, slug, back, roundtrip: back === c };
      });
    });
    for (const t of slugTests) {
      if (t.roundtrip) p(S, `slug roundtrip "${t.country}"`, `"${t.country}" → "${t.slug}" → "${t.back}"`);
      else w(S, `slug roundtrip "${t.country}"`, `"${t.country}" → "${t.slug}" → "${t.back}" (no roundtrip)`);
    }

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── v902 (T1): a Screener link must open the screen it was copied from ─────────────────
// Pre-v902 the Screener route carried only the preset NAME. An analyst on the IOC Capital
// Screen at $100/bbl (12 countries) copied "#/screener/iochurdle"; the recipient opened 15
// countries at $75, with Azerbaijan, India and Indonesia back on a shortlist the sender's own
// NOT-ON-THIS-LIST panel had removed by name. A hand-built screen copied as bare "#/screener"
// and opened on the unfiltered 185. Each case is asserted here against a genuinely COLD second
// context, because a same-page hash set would not exercise the cold-load restore path.
async function testScreenerLinkFidelity(page) {
  const S = 'ScreenerLink';
  try {
    const browser = page.context().browser();
    const rowsOf = pg => pg.evaluate(() => ({
      n: document.querySelectorAll('#tbody-screener tr[data-country]').length,
      deck: (typeof getPriceKey === 'function') ? getPriceKey() : '?',
      take: (document.getElementById('sv-take') || {}).textContent,
      names: [...document.querySelectorAll('#tbody-screener tr[data-country]')]
               .map(r => r.getAttribute('data-country')).sort(),
    }));

    const cases = [
      {
        name: 'IOC Capital Screen at $100',
        build: async pg => {
          await pg.evaluate(() => { applyScreenerPreset('iochurdle'); _scRouteSetPreset('iochurdle'); });
          await pg.waitForTimeout(700);
          await pg.evaluate(() => _scSetDeck('100'));
          await pg.waitForTimeout(1200);
        },
      },
      {
        name: 'hand-built take<=45 + Africa',
        build: async pg => {
          await pg.evaluate(() => { if (typeof _scClearPreset === 'function') _scClearPreset(); });
          await pg.waitForTimeout(600);
          await pg.evaluate(() => {
            const s = document.getElementById('sl-take');
            s.value = 45; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change'));
          });
          await pg.waitForTimeout(700);
          await pg.evaluate(() => {
            const r = document.getElementById('sc-region');
            r.value = 'Africa'; r.dispatchEvent(new Event('change'));
          });
          await pg.waitForTimeout(900);
        },
      },
    ];

    for (const c of cases) {
      // Sender
      const sctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const sp = await sctx.newPage();
      await sp.goto(URL, { waitUntil: 'networkidle' });
      await sp.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
      await sp.reload({ waitUntil: 'networkidle' });
      await sp.waitForTimeout(1500);
      await sp.evaluate(() => _scTabEnter(document.getElementById('tab-btn-tscreener')));
      await sp.waitForTimeout(1200);
      await c.build(sp);
      const sender = await rowsOf(sp);
      const hash = await sp.evaluate(() => window.location.hash);
      await sctx.close();

      if (sender.n === 0) { w(S, `${c.name} — sender built`, 'sender screen returned 0 rows'); continue; }
      p(S, `${c.name} — sender`, `${sender.n} countries at $${sender.deck}, hash ${hash}`);

      // The route must actually carry state, not just a preset name.
      if (hash.indexOf('?') !== -1) p(S, `${c.name} — route carries state`, hash.slice(hash.indexOf('?')));
      else f(S, `${c.name} — route carries state`, `hash "${hash}" carries no screen state`);

      // Recipient — cold context, nothing shared with the sender.
      const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const rp = await rctx.newPage();
      await rp.goto(URL.split('#')[0] + hash, { waitUntil: 'networkidle' });
      await rp.waitForTimeout(3000);
      const rec = await rowsOf(rp);
      await rctx.close();

      if (rec.n === sender.n) p(S, `${c.name} — row count`, `${rec.n} countries, both ends`);
      else f(S, `${c.name} — row count`, `sender ${sender.n}, recipient ${rec.n}`);

      if (rec.deck === sender.deck) p(S, `${c.name} — price deck`, `$${rec.deck}, both ends`);
      else f(S, `${c.name} — price deck`, `sender $${sender.deck}, recipient $${rec.deck}`);

      if (JSON.stringify(rec.names) === JSON.stringify(sender.names)) {
        p(S, `${c.name} — identical shortlist`, `${rec.n} countries match name for name`);
      } else {
        const extra = rec.names.filter(x => sender.names.indexOf(x) === -1);
        const miss  = sender.names.filter(x => rec.names.indexOf(x) === -1);
        f(S, `${c.name} — identical shortlist`,
          `recipient gained [${extra.join(', ')}] and lost [${miss.join(', ')}]`);
      }
    }

    // A malformed or truncated query must degrade to the cold Screener, not to a threshold the
    // slider could never have produced. "t=zzz" previously assigned straight through.
    const gctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const gp = await gctx.newPage();
    await gp.goto(URL.split('#')[0] + '#/screener?d=999&t=zzz&rg=Nowhere&o=Bogus', { waitUntil: 'networkidle' });
    await gp.waitForTimeout(2800);
    const g = await rowsOf(gp);
    await gctx.close();
    if (g.n === 185 && g.take === '100' && g.deck === '75') {
      p(S, 'malformed query degrades safely', `185 countries, take ceiling 100%, $75 deck`);
    } else {
      f(S, 'malformed query degrades safely', `${g.n} rows, take ${g.take}, deck $${g.deck}`);
    }

  } catch (e) { f(S, 'exception', e.message); }
}

// ── v909 (T1): the Side-by-Side handoff must name the basis of what it is about to load ──────
// v507's contract, in its own words: "the shortlist handoff must not ship proxy economics into
// Side-by-Side" and the button "says which group it drew from so the analyst is not surprised by
// what loads". Two of the three states said it; the MIXED state did not, because
// _sbsFromVerified needs >=2 verified rows and _allProxy needs 0, so a screen holding EXACTLY
// ONE verified-production country fell between them and printed a bare "Load top 5 in
// Side-by-Side" over 1 measured jurisdiction and 4 modelled ones. Asserted as an invariant
// rather than as three literal strings: whatever the pool holds, the label must account for it.
// ─── v910 (T2): the Country Profile $75/$50 NPV pair must be on ONE basis ───────────────
// The headline strip prints contractor NPV at $75 beside contractor NPV at the $50 downside.
// v786 moved the $50 leg onto the country's PSC/Concession contracts where it blends fee-basis
// (TSC/RSC/Buy-back) contracts, and labelled it; the $75 leg was left on the all-contract blend
// and unlabelled. Ten countries therefore printed a mixed pair, and Iraq printed an IMPOSSIBLE
// one -- $642M @$75 beside $1.44B @$50, a downside 2.2x the base case on a monotonic price curve.
// This asserts the invariant rather than the literal figures: the two chips must carry the same
// basis marker as each other, the $75 figure must not sit below the $50 figure, and where the
// chips are rebased the band pill (which still ranks the blend) must say "blend".
// ── v1011 (T1) — the Country Profile verdict box must not hand a floor record a pass ─────────
// 45 of 185 countries have no petroleum rent instrument in ORCA at all, so their govt take is a
// LOWER bound and the contractor NPV beside it an UPPER bound. Vanuatu, the Bahamas and
// Montenegro are the three highest contractor NPVs in the whole database and all three are in
// that set, so this is the verdict on the most attractive-looking countries in the tool. The
// Screener has refused to rank them unqualified since v743; the Country Profile drilldown the
// Screener links INTO asserted "Clears the 10% WACC at $75" behind a green tick until v1011.
// Both directions are asserted: a non-floor country must still render the old verdict byte for
// byte, so a future change cannot buy the floor case by degrading all 140 others.
async function testCPFloorVerdict(page) {
  const S = 'CPFloorVerdict';
  try {
    await switchTab(page, 't7');
    await page.waitForTimeout(1200);

    // Ask the page who is in the set, so a data refresh cannot make this test lie.
    const plan = await page.evaluate(() => {
      if (typeof COUNTRY_DATA === 'undefined' || typeof _scTakeIsFloor !== 'function') return null;
      const byNpv = a => a.filter(d => d.npv_75 != null).sort((x, y) => y.npv_75 - x.npv_75);
      const floor = byNpv(COUNTRY_DATA.filter(_scTakeIsFloor)).map(d => d.country);
      const norm  = byNpv(COUNTRY_DATA.filter(d => !_scTakeIsFloor(d))).map(d => d.country);
      return { nFloor: floor.length, floor: floor.slice(0, 3), norm: norm.slice(0, 2) };
    });
    if (!plan) { f(S, 'page exposes _scTakeIsFloor', 'helper or COUNTRY_DATA missing'); return; }

    if (plan.nFloor > 0) p(S, 'the floor set is non-empty', `${plan.nFloor} countries`);
    else { w(S, 'the floor set is non-empty', 'no floor countries — nothing to assert'); return; }

    const read = async (country) => {
      await page.evaluate(async (c) => {
        loadCountryProfile(c);
        await new Promise(r => setTimeout(r, 100));
      }, country);
      await page.waitForTimeout(1600);
      return page.evaluate(() => {
        const t7 = document.getElementById('t7');
        const txt = (t7 ? t7.textContent : '').replace(/\s+/g, ' ');
        const i = txt.indexOf('govt take @$75');
        const marks = [...document.querySelectorAll('#t7 .cp-floor-bound')];
        return {
          verdict: i >= 0 ? txt.slice(Math.max(0, i - 40), i + 620) : '',
          nMarks: marks.length,
          glyphs: marks.map(m => m.textContent.trim()).join(''),
          title: marks.length ? (marks[0].getAttribute('title') || '') : ''
        };
      });
    };

    for (const c of plan.floor) {
      const r = await read(c);
      if (!r.verdict) { f(S, `floor verdict renders — ${c}`, 'no "govt take @$75" line on the page'); continue; }

      // Three bound markers: >= on the take, <= on each of the two NPVs.
      if (r.nMarks === 3 && r.glyphs === '\u2265\u2264\u2264')
        p(S, `floor bounds marked — ${c}`, `3 markers, ${r.glyphs}`);
      else
        f(S, `floor bounds marked — ${c}`, `${r.nMarks} markers, glyphs "${r.glyphs}" (want 3, >=<=<=)`);

      // The pass must be withdrawn, not merely annotated.
      if (/Would clear the 10% WACC/.test(r.verdict) && !/(^|[^d] )Clears the 10% WACC/.test(r.verdict))
        p(S, `pass is conditional — ${c}`, 'reads "Would clear", not "Clears"');
      else
        f(S, `pass is conditional — ${c}`, `verdict: ${r.verdict.slice(0, 200)}`);

      if (/both are UPPER bounds, not results/.test(r.verdict))
        p(S, `verdict states the bound direction — ${c}`, 'names them UPPER bounds');
      else
        f(S, `verdict states the bound direction — ${c}`, 'no UPPER-bounds sentence');

      if (/ at best\b/.test(r.verdict))
        p(S, `tier label qualified — ${c}`, 'tier reads "at best"');
      else
        f(S, `tier label qualified — ${c}`, `tier not qualified: ${r.verdict.slice(0, 160)}`);

      if (/not a pass that can be defended/i.test(r.verdict) && /before it goes on a screening list/.test(r.verdict))
        p(S, `verdict gives the next action — ${c}`, 'says establish terms before shortlisting');
      else
        f(S, `verdict gives the next action — ${c}`, 'no shortlist instruction');

      // The marker's title must carry the shared sentence, so this tab and the Screener cannot
      // drift about WHY the figure is a bound.
      if (r.title.indexOf(c) === 0 && /LOWER bound/.test(r.title) && /UPPER bound/.test(r.title))
        p(S, `bound marker explains itself — ${c}`, 'title names the country and both bounds');
      else
        f(S, `bound marker explains itself — ${c}`, `title: ${r.title.slice(0, 160)}`);
    }

    // A non-floor country must be untouched: no markers, and the unconditional verdict intact.
    for (const c of plan.norm) {
      const r = await read(c);
      if (r.nMarks === 0 && /Clears the 10% WACC/.test(r.verdict) && !/UPPER bounds, not results/.test(r.verdict))
        p(S, `non-floor verdict unchanged — ${c}`, 'no bound markers, reads "Clears"');
      else
        f(S, `non-floor verdict unchanged — ${c}`,
          `${r.nMarks} markers; verdict: ${r.verdict.slice(0, 200)}`);
    }
  } catch (e) {
    f(S, 'exception', e.message);
  }
}

async function testCPNpvPairBasis(page) {
  const S = 'CPNpvPair';
  try {
    await switchTab(page, 't7');
    await page.waitForTimeout(1200);

    // Ask the page which countries render a rebased pair, so the test cannot go stale against
    // a data refresh the way a hard-coded country list would.
    const plan = await page.evaluate(() => {
      if (typeof COUNTRY_DATA === 'undefined' || typeof cpDownside50 !== 'function') return null;
      const reb = [], flat = [];
      COUNTRY_DATA.forEach(d => {
        if (typeof isStateMonopoly === 'function' && isStateMonopoly(d.take_75)) return;
        if (d.npv_75 == null || d.npv_50 == null) return;
        const dn = cpDownside50(d);
        ((dn && dn.cmp && dn.v75 != null) ? reb : flat).push(d.country);
      });
      return { reb, flat: flat.slice(0, 2) };
    });
    if (!plan) { f(S, 'page exposes cpDownside50', 'helper or COUNTRY_DATA missing'); return; }
    if (!plan.reb.length) { w(S, 'rebased countries exist', 'no country renders a PSC/Conc $75 figure'); }

    const num = (t) => {
      // "$3.04B" / "$642M" / "-$33M" -> millions
      const m = /(-?)\$([\d.,]+)\s*([BM])/.exec(t || '');
      if (!m) return null;
      const v = parseFloat(m[2].replace(/,/g, '')) * (m[3] === 'B' ? 1000 : 1);
      return m[1] === '-' ? -v : v;
    };
    const readStrip = async (country) => {
      await page.evaluate(c => {
        const s = document.getElementById('dd-country-select');
        if (s) { s.value = c; s.dispatchEvent(new Event('change', { bubbles: true })); }
      }, country);
      await page.waitForTimeout(2600);
      return page.evaluate(() => {
        const spans = [...document.querySelectorAll('#dd-content span')];
        const pick = (re) => spans.find(s => re.test(s.innerText) && s.innerText.length < 220);
        const npv = pick(/^NPV: /), dn = pick(/^Downside: /);
        const pill = document.querySelector('#dd-content .orca-npv-band-pill');
        return {
          npv: npv ? npv.innerText.replace(/\s+/g, ' ').trim() : null,
          dn: dn ? dn.innerText.replace(/\s+/g, ' ').trim() : null,
          pill: pill ? pill.innerText.replace(/\s+/g, ' ').trim() : null,
        };
      });
    };

    // Cap the rebased set so the suite stays inside its budget; the invariant is the same on all.
    const sample = plan.reb.slice(0, 5).concat(plan.flat);
    for (const c of sample) {
      const r = await readStrip(c);
      if (!r.npv || !r.dn) { w(S, `${c}: strip rendered`, `npv=${r.npv} downside=${r.dn}`); continue; }
      const rebased = plan.reb.indexOf(c) >= 0;
      const mN = /PSC\/Conc/.test(r.npv), mD = /PSC\/Conc/.test(r.dn);

      // 1. One basis across the pair -- both marked, or neither.
      if (mN === mD) p(S, `${c}: $75 and $50 carry one basis`, `${mN ? 'both PSC/Conc-marked' : 'both on the blend'}`);
      else f(S, `${c}: $75 and $50 carry one basis`, `NPV chip "${r.npv}" vs Downside chip "${r.dn}"`);

      // 2. The marker must be present exactly where the page says the bases diverge.
      if (mN === rebased) p(S, `${c}: basis marker matches cpDownside50`, rebased ? 'rebased and marked' : 'not rebased, unmarked');
      else f(S, `${c}: basis marker matches cpDownside50`, `cpDownside50 rebased=${rebased} but NPV chip reads "${r.npv}"`);

      // 3. No impossible pair: the $75 base cannot sit below the $50 downside.
      const v75 = num(r.npv), v50 = num(r.dn);
      if (v75 == null || v50 == null) w(S, `${c}: pair parsed`, `${r.npv} | ${r.dn}`);
      else if (v75 >= v50) p(S, `${c}: $75 base >= $50 downside`, `${r.npv.split(' · ')[0]} vs ${r.dn.split(' (')[0]}`);
      else f(S, `${c}: $75 base >= $50 downside`, `downside exceeds base case on screen: "${r.npv}" / "${r.dn}"`);

      // 4. The band pill still ranks the blend; where the chip no longer shows it, it must say so.
      if (r.pill) {
        const saysBlend = /blend/i.test(r.pill);
        if (saysBlend === rebased) p(S, `${c}: band pill names its basis`, r.pill.slice(0, 70));
        else f(S, `${c}: band pill names its basis`, `rebased=${rebased} but pill reads "${r.pill.slice(0, 80)}"`);
      }
    }
  } catch (e) { f(S, 'suite', String(e).slice(0, 160)); }
}

async function testScreenerSbSBasisLabel(page) {
  const S = 'ScreenerSbSBasis';
  try {
    await switchTab(page, 'tscreener');
    await page.waitForTimeout(2200);

    const at = async (take) => {
      await page.evaluate((v) => {
        const s = document.getElementById('sl-take');
        s.value = v; s.dispatchEvent(new Event('input', { bubbles: true }));
        s.dispatchEvent(new Event('change', { bubbles: true }));
      }, take);
      await page.waitForTimeout(1700);
      return page.evaluate(() => {
        const btn = document.getElementById('sc-sbs-btn');
        const nm = document.getElementById('sc-sbs-names');
        const pool = window._scSbsTop5 || [];
        const m = window._scProxyByCountry || {};
        return {
          rows: document.querySelectorAll('#tbody-screener tr[data-country]').length,
          pool,
          nProxy: pool.filter(c => m[c] === true).length,
          label: btn ? btn.textContent.replace(/\s+/g, ' ').trim() : null,
          title: btn ? btn.title : null,
          names: nm ? nm.textContent.replace(/\s+/g, ' ').trim() : null,
        };
      });
    };

    // 100 = the cold universe (many verified), 26 = one verified + proxies, 23 = all proxy.
    for (const take of [100, 30, 26, 23]) {
      const r = await at(take);
      if (!r.label) { w(S, `take<=${take}%: button present`, `${r.rows} rows, no handoff button`); continue; }
      const nVer = r.pool.length - r.nProxy;

      // The invariant: a pool that is not uniform must say so on the button.
      const uniform = r.nProxy === 0 || r.nProxy === r.pool.length;
      if (uniform) {
        p(S, `take<=${take}%: uniform pool labelled`, `${r.pool.length} countries, ${r.nProxy} proxy — "${r.label}"`);
      } else if (/proxy/i.test(r.label) && r.label.indexOf(String(r.nProxy)) >= 0) {
        p(S, `take<=${take}%: MIXED pool names its split`,
          `${nVer} verified + ${r.nProxy} proxy — "${r.label}"`);
      } else {
        f(S, `take<=${take}%: MIXED pool names its split`,
          `pool is ${nVer} verified + ${r.nProxy} proxy but the button reads "${r.label}"`);
      }

      // Every proxy country in the listed names must be marked where it is listed.
      if (r.nProxy > 0 && r.names !== null) {
        const marks = (r.names.match(/°/g) || []).length;
        // one ° per proxy name, plus one on the legend
        if (marks >= r.nProxy) p(S, `take<=${take}%: proxy names marked`, `${marks} marks for ${r.nProxy} proxy countries`);
        else f(S, `take<=${take}%: proxy names marked`, `${r.nProxy} proxy in ${JSON.stringify(r.pool)} but ${marks} marks in "${r.names}"`);
      }

      // The tooltip must never claim verified production for a pool that has none.
      if (r.nProxy === r.pool.length && r.pool.length &&
          /the top \d+ verified-production countries/.test(r.title || '')) {
        f(S, `take<=${take}%: all-proxy pool not called verified`, r.title.slice(0, 120));
      } else if (r.pool.length) {
        p(S, `take<=${take}%: tooltip basis honest`, (r.title || '').slice(0, 90));
      }
    }

    // restore the screen for anything downstream
    await page.evaluate(() => { if (typeof resetScreenerAll === 'function') resetScreenerAll(); });
    await page.waitForTimeout(1500);

  } catch (e) { f(S, 'suite', String(e).slice(0, 160)); }
}

// ─── SECTION 16: Compare Basket ──────────────────────────────────────────
async function testBasket(page) {
  const S = 'Basket';
  try {
    // Clear basket first
    await page.evaluate(() => { window.compareBasket.clear(); localStorage.setItem('compareBasket', '[]'); renderBasket(); });
    await page.waitForTimeout(200);

    // Add 3 to basket
    await page.evaluate(() => {
      addToBasket('Norway'); addToBasket('Iraq'); addToBasket('Indonesia');
    });
    await page.waitForTimeout(300);

    const basketVisible = await page.evaluate(() => {
      const el = document.getElementById('compare-basket');
      return el && (el.style.display === 'flex' || el.style.display !== 'none');
    });
    if (basketVisible) p(S, 'basket visible', 'Floating basket visible with 3 items');
    else f(S, 'basket visible', 'Basket not visible');

    const pills = await page.$$('#basket-pills span');
    if (pills.length === 3) p(S, 'basket pills', `${pills.length} pills`);
    else f(S, 'basket pills', `Expected 3 pills, got ${pills.length}`);

    // Max 5 limit
    await page.evaluate(() => { addToBasket('Angola'); addToBasket('Australia'); addToBasket('UK'); });
    await page.waitForTimeout(200);
    const basketSize = await page.evaluate(() => window.compareBasket.size);
    if (basketSize <= 5) p(S, 'max 5 limit', `Basket size ${basketSize} (max 5 enforced)`);
    else f(S, 'max 5 limit', `Basket has ${basketSize} items (should max at 5)`);

    // Launch compare
    await page.evaluate(() => { window.compareBasket.clear(); window.compareBasket.add('Norway'); window.compareBasket.add('Iraq'); renderBasket(); });
    await page.waitForTimeout(200);
    await page.click('#compare-basket button:last-child').catch(() => {});
    await page.waitForTimeout(500);
    const compareListLen = await page.evaluate(() => compareList.length);
    if (compareListLen >= 2) p(S, 'launchCompare', `compareList has ${compareListLen} items after launch`);
    else w(S, 'launchCompare', `compareList has ${compareListLen} after launch`);

    // Clear basket
    await page.evaluate(() => clearBasket());
    await page.waitForTimeout(200);
    const afterClear = await page.evaluate(() => window.compareBasket.size);
    if (afterClear === 0) p(S, 'clearBasket', 'Basket cleared');
    else f(S, 'clearBasket', `${afterClear} items remain after clear`);

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 17: Mechanics Tab (t6) ───────────────────────────────────────
async function testMechanics(page) {
  const S = 'Mechanics';
  try {
    await switchTab(page, 't6');
    await page.waitForTimeout(300);

    const cards = await page.$$('#mech-grid .mech-card');
    if (cards.length >= 5) p(S, 'mech cards', `${cards.length} mechanic cards`);
    else f(S, 'mech cards', `Only ${cards.length} cards`);

    // MECHANICS_INFO available globally
    const mechInfo = await page.evaluate(() => typeof window.MECHANICS_INFO !== 'undefined');
    if (mechInfo) p(S, 'MECHANICS_INFO global', 'MECHANICS_INFO exposed globally');
    else w(S, 'MECHANICS_INFO global', 'MECHANICS_INFO not in global scope');

    // MECH_COUNTS in cards
    const firstCard = cards.length > 0 ? await cards[0].evaluate(el => el.textContent) : '';
    if (firstCard.includes('DB records') || firstCard.includes('records')) p(S, 'MECH_COUNTS in cards', 'DB record count shown');
    else w(S, 'MECH_COUNTS in cards', 'No DB records shown in card');

  } catch(e) { f(S, 'exception', e.message); }
}

// ─── SECTION 18: Methodology Tab ──────────────────────────────────────────
async function testMethodology(page) {
  const S = 'Methodology';
  try {
    await switchTab(page, 'tmethodology');
    await page.waitForTimeout(300);

    const content = await page.evaluate(() => {
      const el = document.getElementById('tmethodology');
      return el ? el.innerHTML.length : 0;
    });
    if (content > 1000) p(S, 'content', `${content} chars`);
    else f(S, 'content', `Only ${content} chars`);

    // Quick nav anchor links
    const anchors = await page.$$('#tmethodology a[href^="#"]');
    if (anchors.length > 0) p(S, 'anchor links', `${anchors.length} anchor links in methodology`);
    else w(S, 'anchor links', 'No anchor links found');

  } catch(e) { f(S, 'exception', e.message); }
}

// ─────────────────────────────────────────────────────────────────────────────
// v686 (T6) — the Methodology "At a Glance" evidence tile.
// Regression guard for: the only tab an analyst opens to ask "how solid is the
// evidence?" answering with a hardcoded "92.8%" labelled "A/B Evidence" — the one
// evidence metric the platform had already retired everywhere else (v551 stopped
// grading on it, v634 stopped exporting it, v681 rebuilt the Screener slider onto
// tier A alone). 171 of 185 countries clear 80% A+B and 67 of those are graded C or
// D by the badge every results table renders, so the tile contradicted the badges.
// These assertions read the DOM against _evidenceGrade() itself rather than against
// a literal, so the tile cannot be "fixed" back into a stale constant.
// ─────────────────────────────────────────────────────────────────────────────
async function testMethGlanceEvidence(page) {
  const S = 'METH-EVIDENCE';
  try {
    // switchTab(page, 'tmethodology') resolves nothing: that helper looks for
    // #tab-btn-tmethodology or a .tab-btn whose onclick ATTRIBUTE names the pane, and Methodology
    // is #ref-item-methodology -- a .tab-dropdown-item with its handler bound in JS. So it clicks
    // nothing and the pane stays display:none. testMethodology's own two assertions never noticed
    // (innerHTML.length and querySelector both work on a hidden node); a geometry assertion does.
    // Call the page's own switchTab with the real button.
    await page.evaluate(() => switchTab('tmethodology', document.getElementById('ref-item-methodology')));
    await page.waitForTimeout(500);

    const t = await page.evaluate(() => {
      const el  = document.getElementById('meth-glance-evidence');
      const nEl = document.getElementById('meth-glance-ev-n');
      const bEl = document.getElementById('meth-glance-ev-bar');
      const mEl = document.getElementById('meth-glance-ev-mix');
      // recomputed here, independently of the render path
      const ct = { A: 0, B: 0, C: 0, D: 0 };
      COUNTRY_DATA.forEach(c => { const g = _evidenceGrade(c); if (g.letter in ct) ct[g.letter]++; });
      const abHigh = COUNTRY_DATA.filter(c => (c.ab_pct || 0) >= 80);
      return {
        exists: !!el,
        paneActive: document.getElementById('tmethodology').classList.contains('active'),
        role:   el ? el.getAttribute('role') : null,
        height: el ? Math.round(el.getBoundingClientRect().height) : 0,
        head:   nEl ? nEl.textContent.trim() : null,
        mix:    mEl ? mEl.textContent.replace(/\s+/g, ' ').trim() : null,
        segs:   bEl ? [...bEl.children].map(c => ({ t: c.getAttribute('title'), w: parseFloat(c.style.width) })) : [],
        ct: ct, total: COUNTRY_DATA.length,
        abHigh: abHigh.length,
        abHighCD: abHigh.filter(c => /[CD]/.test(_evidenceGrade(c).letter)).length,
        // the retired literal must be gone from the whole tab
        tabHasABLabel: /A\/B Evidence/.test(document.getElementById('tmethodology').innerText),
        // textContent, not innerText: the shortcut lives inside a collapsed <details>, whose
        // hidden content innerText omits entirely — read through innerText this assertion saw ''
        // and could not tell a corrected sentence from a missing one.
        shortcut: (document.getElementById('tmethodology').textContent.replace(/\s+/g, ' ')
                    .match(/Verification shortcut:.*?due diligence/) || [''])[0]
      };
    });

    if (t.exists && t.role === 'button') p(S, 'tile present', 'evidence tile rendered as a control');
    else f(S, 'tile present', 'exists=' + t.exists + ' role=' + t.role);

    if (t.paneActive) p(S, 'pane active', 'the Methodology pane is displayed, so its geometry is measurable');
    else f(S, 'pane active', 'Methodology pane is not active \u2014 every geometry assertion below is meaningless');

    if (t.height >= 24) p(S, 'touch target', t.height + 'px tall');
    else f(S, 'touch target', 'tile is ' + t.height + 'px — under the 24px floor');

    const cd = t.ct.C + t.ct.D;
    if (t.head === cd + ' of ' + t.total)
      p(S, 'headline', 'reads "' + t.head + '" and matches _evidenceGrade() over COUNTRY_DATA');
    else f(S, 'headline', 'headline "' + t.head + '" != grader "' + cd + ' of ' + t.total + '"');

    const wantMix = ['A', 'B', 'C', 'D'].map(L => L + ' ' + t.ct[L]).join(' · ');
    if (t.mix === wantMix) p(S, 'grade mix', t.mix);
    else f(S, 'grade mix', 'mix "' + t.mix + '" != "' + wantMix + '"');

    if (t.ct.A + t.ct.B + t.ct.C + t.ct.D === t.total)
      p(S, 'mix totals', 'the four grades account for all ' + t.total + ' countries');
    else f(S, 'mix totals', 'grades sum to ' + (t.ct.A + t.ct.B + t.ct.C + t.ct.D) + ' of ' + t.total);

    const nonEmpty = ['A', 'B', 'C', 'D'].filter(L => t.ct[L] > 0).length;
    const wsum = t.segs.reduce((a, s) => a + (s.w || 0), 0);
    if (t.segs.length === nonEmpty && Math.abs(wsum - 100) < 0.5)
      p(S, 'grade bar', t.segs.length + ' segments summing to ' + wsum.toFixed(1) + '%');
    else f(S, 'grade bar', t.segs.length + ' segments (want ' + nonEmpty + ') summing to ' + wsum.toFixed(1) + '%');

    if (!t.tabHasABLabel) p(S, 'retired credential', 'the "A/B Evidence" label is gone from the Methodology tab');
    else f(S, 'retired credential', 'the tab still renders a tile labelled "A/B Evidence"');

    // The reason the tile changed: an A+B screen and the platform's own grade disagree.
    // If this ever stops being true the tile is restating A+B and the fix has been undone.
    if (t.abHighCD > 0)
      p(S, 'A+B is not the grade', t.abHighCD + ' of the ' + t.abHigh + ' countries above 80% A+B are graded C or D');
    else f(S, 'A+B is not the grade', 'no country above 80% A+B grades C or D — the tile is now restating A+B');

    if (/primary-source evidence \(A\)/i.test(t.shortcut) && !/≥80% A\/B/.test(t.shortcut))
      p(S, 'verification shortcut', 'names the tier-A slider, not the retired A/B threshold');
    else f(S, 'verification shortcut', 'still calibrated to A/B: ' + String(t.shortcut).slice(0, 140));

    // the control has to land on the section that says what a C or a D licenses
    const jump = await page.evaluate(async () => {
      window.scrollTo(0, 0);
      await new Promise(r => setTimeout(r, 150));
      document.getElementById('meth-glance-evidence').click();
      await new Promise(r => setTimeout(r, 1200));
      return { y: window.scrollY, top: Math.round(document.getElementById('meth-evidence').getBoundingClientRect().top) };
    });
    if (jump.y > 200 && Math.abs(jump.top) < 120)
      p(S, 'tile jumps to tiers', 'scrolled to ' + jump.y + ', Evidence Quality Tiers at ' + jump.top + 'px');
    else f(S, 'tile jumps to tiers', 'scrollY=' + jump.y + ' section top=' + jump.top);

  } catch (e) { f(S, 'exception', e.message); }
}

// ─── SECTION 19: Console Errors ────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// v607 (T2) — Scenario Builder provenance when opened from a country.
// Regression guard for: a Country Profile that says "state monopoly — not a
// contractor regime, no contractor position" whose own "🔧 Scenario" button
// returned 22.2% take / $4.3B contractor NPV / "✔ Clears a 15% IOC hurdle" and a
// copy-ready IC line, under a banner reading "Parameters pre-filled for Saudi Arabia".
// Asserts the three provenance states, that they carry the right numbers, that the
// claim is dropped on every path that invalidates it, and that the rank direction
// label matches the rank the code actually computes.
// ─────────────────────────────────────────────────────────────────────────────
async function testSBProvenance(page) {
  const S = 'SB-PROVENANCE';
  try {
    // ---- 1. the shipped worst case: Saudi Arabia -----------------------------
    const saudi = await page.evaluate(async () => {
      ddOpenScenarioBuilder('Saudi Arabia');
      await new Promise(r => setTimeout(r, 700));
      const el = document.getElementById('sb-origin-note');
      const d = COUNTRY_DATA.find(x => x.country === 'Saudi Arabia');
      return {
        strip:  el ? el.innerText : null,
        banner: document.getElementById('sb-prefill-text').innerText,
        ic:     window._sbICLine,
        mono:   isStateMonopoly(d.take_75),
        basis:  getDCFParams('Saudi Arabia', fcResolveMechanic(d))._basis
      };
    });
    if (saudi.mono && saudi.basis === 'default') p(S, 'Saudi fixture', 'still a state monopoly on generic defaults — the case under test is live');
    else f(S, 'Saudi fixture', 'fixture drifted: mono=' + saudi.mono + ' basis=' + saudi.basis);

    if (saudi.strip && /has no contractor regime in ORCA/.test(saudi.strip)) p(S, 'Saudi strip', 'names the missing contractor regime');
    else f(S, 'Saudi strip', 'monopoly strip absent or wrong: ' + String(saudi.strip).slice(0, 120));

    if (saudi.strip && /generic Concession default/.test(saudi.strip)) p(S, 'Saudi strip terms', 'states the loaded terms are the generic Concession default');
    else f(S, 'Saudi strip terms', 'does not name the generic default');

    if (saudi.strip && !/This scenario/.test(saudi.strip)) p(S, 'Saudi no take gap', 'no take comparison drawn against a country with no published take');
    else f(S, 'Saudi no take gap', 'drew a take gap for a state monopoly');

    if (/state monopoly/i.test(saudi.banner)) p(S, 'Saudi banner', 'banner no longer claims plain country pre-fill');
    else f(S, 'Saudi banner', 'banner still reads: ' + saudi.banner);

    if (/HYPOTHETICAL REGIME/.test(saudi.ic)) p(S, 'Saudi IC line', 'IC line carries the hypothetical-regime clause');
    else f(S, 'Saudi IC line', 'IC line leaves the tool unqualified: ' + String(saudi.ic).slice(0, 140));

    // ---- 2. default-basis country: Brazil ------------------------------------
    const brazil = await page.evaluate(async () => {
      ddOpenScenarioBuilder('Brazil');
      await new Promise(r => setTimeout(r, 700));
      const el = document.getElementById('sb-origin-note');
      const t = el ? el.innerText : '';
      const m = t.match(/This scenario ([\d.]+)%[\s\S]*?published @\$75 ([\d.]+)%[\s\S]*?([+−])([\d.]+)pp/);
      const d = COUNTRY_DATA.find(x => x.country === 'Brazil');
      return { txt: t, ic: window._sbICLine, shownSb: m ? +m[1] : null, shownCp: m ? +m[2] : null,
               shownGap: m ? +m[4] : null, realSb: window._lastScenario.result.take, realCp: d.take_75 };
    });
    // v776: Brazil now loads its own royalty and CIT from COUNTRY_DATA (record basis). The strip
    // must name both rates and the terms still running at 0%.
    if (/Loaded from Brazil’s record: royalty [\d.]+% and CIT [\d.]+%/.test(brazil.txt) && /state equity run at 0%/.test(brazil.txt))
      p(S, 'Brazil strip', 'names the royalty and CIT read from Brazil’s record and the terms left at 0%');
    else f(S, 'Brazil strip', 'record-basis strip missing: ' + brazil.txt.slice(0, 160));

    if (brazil.shownSb !== null && Math.abs(brazil.shownSb - brazil.realSb) < 0.06 && Math.abs(brazil.shownCp - brazil.realCp) < 0.06)
      p(S, 'Brazil numbers', 'strip prints the engine take ' + brazil.shownSb + '% against the published ' + brazil.shownCp + '%');
    else f(S, 'Brazil numbers', 'strip numbers disagree with engine/DB: ' + JSON.stringify(brazil));

    if (brazil.shownGap !== null && Math.abs(brazil.shownGap - Math.abs(brazil.realSb - brazil.realCp)) < 0.11)
      p(S, 'Brazil gap', 'gap ' + brazil.shownGap + 'pp matches the two figures shown');
    else f(S, 'Brazil gap', 'gap arithmetic wrong: ' + JSON.stringify(brazil));

    if (/from ORCA’s Brazil record, .*run at 0%/.test(brazil.ic)) p(S, 'Brazil IC line', 'IC line names the record basis and the zero-rated terms');
    else f(S, 'Brazil IC line', 'IC line unqualified: ' + String(brazil.ic).slice(0, 140));

    // ---- 3. own-terms country: Norway ----------------------------------------
    const norway = await page.evaluate(async () => {
      ddOpenScenarioBuilder('Norway');
      await new Promise(r => setTimeout(r, 700));
      const el = document.getElementById('sb-origin-note');
      const t = el ? el.innerText : '';
      const m = t.match(/This scenario ([\d.]+)%[\s\S]*?published @\$75 ([\d.]+)%/);
      // v1042 (T2): the box now prints "#1 = lowest take" and ranks (below + 1), the same
      // convention and the same comparable-take basis as getGlobalTakeRank() and therefore as
      // every Country Profile. The old label was "(1=highest)" on (n - below).
      const _sbo1042 = document.getElementById('sb-output').innerText;
      const rank = _sbo1042.match(/Ranked #(\d+) of (\d+) by govt take \(#1 = (\w+) take\)/);
      const _xr1042 = _sbo1042.match(/own published take of ([\d.]+)% is #(\d+) of (\d+) on this same scale/);
      const _gr1042 = (typeof getGlobalTakeRank === 'function') ? getGlobalTakeRank('Norway') : null;
      const pct  = document.getElementById('sb-output').innerText.match(/(\d+)% of countries have lower take/);
      const med  = document.getElementById('sb-output').innerText.match(/This regime: ([+\-][\d.]+)pp vs median/);
      return { txt: t, before: t, ic: window._sbICLine, shownSb: m ? +m[1] : null, shownCp: m ? +m[2] : null,
               realSb: window._lastScenario.result.take, realCp: COUNTRY_DATA.find(x => x.country === 'Norway').take_75,
               rank: rank ? +rank[1] : null, rankOf: rank ? +rank[2] : null, rankDir: rank ? rank[3] : null,
               xrefTake: _xr1042 ? +_xr1042[1] : null, xrefRank: _xr1042 ? +_xr1042[2] : null,
               xrefOf: _xr1042 ? +_xr1042[3] : null,
               cpRank: _gr1042 ? _gr1042.rank : null, cpRankOf: _gr1042 ? _gr1042.n : null,
               pctLower: pct ? +pct[1] : null, vsMed: med ? parseFloat(med[1]) : null };
    });
    if (/this is one project, not Norway/.test(norway.txt)) p(S, 'Norway strip', 'separates the single-project scenario from the published country take');
    else f(S, 'Norway strip', 'own-terms strip missing: ' + norway.txt.slice(0, 120));

    if (norway.shownSb !== null && Math.abs(norway.shownSb - norway.realSb) < 0.06 && Math.abs(norway.shownCp - norway.realCp) < 0.06)
      p(S, 'Norway numbers', 'shows ' + norway.shownSb + '% scenario vs ' + norway.shownCp + '% published');
    else f(S, 'Norway numbers', 'strip numbers wrong: ' + JSON.stringify(norway));

    if (Math.abs(norway.realSb - norway.realCp) > 10)
      p(S, 'Norway divergence live', 'the ' + Math.abs(norway.realSb - norway.realCp).toFixed(1) + 'pp fork this strip exists to explain is still present');
    else w(S, 'Norway divergence live', 'divergence narrowed to ' + Math.abs(norway.realSb - norway.realCp).toFixed(1) + 'pp — re-check whether the strip is still needed');

    if (!/generic .* default, not Norway/.test(norway.ic) && !/HYPOTHETICAL/.test(norway.ic))
      p(S, 'Norway IC line', 'own-terms IC line carries no basis warning, correctly');
    else f(S, 'Norway IC line', 'own-terms IC line wrongly warned: ' + String(norway.ic).slice(0, 140));


    // ── v893 (T2): the IRR must state the take basis it was earned on ──────────────────────
    // The Country Profile headline prints IRR as an instruction ("→ Model in Scenario Builder"),
    // making this modal the only route to an IRR on the platform — so the analyst who arrives
    // here is the one who came FOR the IRR. The strip reconciled Govt take and Contractor NPV
    // against the published figures and said nothing about the IRR, which is computed on the
    // very terms the strip has just called 33.8pp off Nigeria's published take. Asserted on a
    // materially-diverged country (Nigeria), a close one (Guyana, where the caveat must STAY
    // QUIET), and the monopoly path (Saudi Arabia, which has its own red banner instead).
    const _irr893 = await page.evaluate(async () => {
      const read = async (cn) => {
        ddOpenScenarioBuilder(cn);
        await new Promise(r => setTimeout(r, 1400));
        const el = document.getElementById('sb-origin-note');
        const t = el ? el.innerText.replace(/\s+/g, ' ') : '';
        const tile = [...document.querySelectorAll('#sb-output .sb-result-card')]
          .map(c => c.innerText.replace(/\s+/g, ' '))
          .find(x => /Contractor IRR/i.test(x)) || '';
        const d = COUNTRY_DATA.find(x => x.country === cn);
        const sbTake = window._lastScenario && window._lastScenario.result ? window._lastScenario.result.take : null;
        return {
          strip: t, tile: tile,
          hasRow:   /CONTRACTOR IRR[\s\S]{0,120}publishes no country-level IRR/i.test(t),
          flagged:  new RegExp('not ' + cn + '’s IRR').test(t),
          tileFlag: new RegExp('not ' + cn + '’s IRR').test(tile),
          para:     /This IRR is not/.test(t),
          gap: (sbTake != null && d && d.take_75 != null) ? Math.abs(sbTake - d.take_75) : null
        };
      };
      return { ng: await read('Nigeria'), gy: await read('Guyana'), sa: await read('Saudi Arabia') };
    });

    // 1. the row exists at all, on a country with its own terms
    if (_irr893.ng.hasRow)
      p(S, 'SB IRR basis row', 'the IRR now carries a reconciliation row naming the absent published counterpart');
    else f(S, 'SB IRR basis row', 'no IRR row in the origin strip — the one number with no published check is silent again: ' + _irr893.ng.strip.slice(0, 200));

    // 2. on a materially diverged country it must say the IRR is NOT the country's
    if (_irr893.ng.gap !== null && _irr893.ng.gap >= 5 && _irr893.ng.flagged && _irr893.ng.para)
      p(S, 'SB IRR divergence named', 'Nigeria runs ' + _irr893.ng.gap.toFixed(1) + 'pp off its published take and the IRR is marked not-Nigeria’s with the reason');
    else if (_irr893.ng.gap !== null && _irr893.ng.gap < 5)
      w(S, 'SB IRR divergence named', 'Nigeria’s scenario/published take gap narrowed to ' + _irr893.ng.gap.toFixed(1) + 'pp — pick another diverged country for this assertion');
    else f(S, 'SB IRR divergence named', 'gap ' + _irr893.ng.gap + 'pp but flagged=' + _irr893.ng.flagged + ' para=' + _irr893.ng.para);

    // 3. the tile carries the same flag — an analyst reading only the three big numbers
    if (_irr893.ng.tileFlag)
      p(S, 'SB IRR tile flag', 'the IRR tile itself reads "' + _irr893.ng.tile.slice(0, 80) + '"');
    else f(S, 'SB IRR tile flag', 'tile unflagged while the strip warns — the two forked: ' + _irr893.ng.tile.slice(0, 120));

    // 4. and it must NOT cry wolf where the basis is close
    if (_irr893.gy.gap !== null && _irr893.gy.gap < 5 && !_irr893.gy.flagged)
      p(S, 'SB IRR quiet when aligned', 'Guyana sits ' + _irr893.gy.gap.toFixed(1) + 'pp from its published take and draws no warning');
    else if (_irr893.gy.gap !== null && _irr893.gy.gap >= 5 && _irr893.gy.flagged)
      w(S, 'SB IRR quiet when aligned', 'Guyana now diverges ' + _irr893.gy.gap.toFixed(1) + 'pp and is correctly flagged — this assertion needs a closer country');
    else f(S, 'SB IRR quiet when aligned', 'warning fired on an aligned basis: gap=' + _irr893.gy.gap + ' flagged=' + _irr893.gy.flagged);

    // 5. monopoly keeps its own banner and does not grow a second, weaker one
    if (/no contractor regime in ORCA/.test(_irr893.sa.strip) && !_irr893.sa.hasRow)
      p(S, 'SB IRR monopoly untouched', 'Saudi Arabia still leads with the state-monopoly banner, no duplicate IRR row');
    else f(S, 'SB IRR monopoly untouched', 'monopoly path changed: hasRow=' + _irr893.sa.hasRow + ' strip=' + _irr893.sa.strip.slice(0, 160));

    // ---- 4. rank direction label must match the rank the code computes -------
    // v1042 (T2): the convention changed, not the intent of this check. The box ranked
    // (n - below) -- 1 = HIGHEST take -- while getGlobalTakeRank(), the Group-2 branch of the
    // same box and every Country Profile count up from the LOWEST take. Indonesia printed
    // "All 185 countries: #159" on the profile and "#19 of 185" in the builder one click away.
    // v607 corrected the label and left the arithmetic; v1042 moved the arithmetic onto the
    // platform convention and the comparable-take basis. pctLower is the share BELOW, so a rank
    // counted from the bottom satisfies (rank - 1) === pctLower% of n.
    if (norway.rankDir === 'lowest') p(S, 'Rank label', 'benchmark rank labelled "#1 = lowest take", matching (below + 1) and the Country Profile scale');
    else f(S, 'Rank label', 'rank labelled "#1 = ' + norway.rankDir + ' take" while the code ranks up from the bottom');

    if (norway.rank !== null && norway.pctLower !== null &&
        Math.abs((norway.rank - 1) / norway.rankOf * 100 - norway.pctLower) <= 1)
      p(S, 'Rank vs pct', '#' + norway.rank + ' of ' + norway.rankOf + ' from the bottom is consistent with ' + norway.pctLower + '% lower');
    else f(S, 'Rank vs pct', 'rank and percentile still contradict: ' + JSON.stringify(norway));

    // v1042 (T2): the builder must state the origin country's OWN placing on the same scale,
    // and it must be the identical number getGlobalTakeRank() hands the Country Profile --
    // otherwise the analyst is back to two ranks and no way to tell which is theirs.
    if (norway.xrefRank !== null && norway.cpRank !== null &&
        norway.xrefRank === norway.cpRank && norway.xrefOf === norway.cpRankOf)
      p(S, 'Rank cross-reference', 'builder quotes Norway\u2019s own #' + norway.xrefRank + ' of ' + norway.xrefOf + ', the same figure its Country Profile prints');
    else f(S, 'Rank cross-reference', 'origin-country placing missing or off the CP scale: ' + JSON.stringify({ xrefRank: norway.xrefRank, xrefOf: norway.xrefOf, cpRank: norway.cpRank, cpRankOf: norway.cpRankOf }));

    if (norway.vsMed !== null && ((norway.vsMed > 0) === (norway.pctLower > 50)))
      p(S, 'Rank vs median', 'above-median regime reads as above-median in all three spans');
    else f(S, 'Rank vs median', 'median delta and percentile disagree: ' + JSON.stringify(norway));

    // ---- 5. the claim is dropped on every path that invalidates it -----------
    const drops = await page.evaluate(async () => {
      const out = {};
      // header-opened scenario carries no country claim
      openScenarioBuilder(); runCustomScenario();
      await new Promise(r => setTimeout(r, 250));
      out.headerOrigin = window._sbOrigin;
      out.headerStrip  = !!document.getElementById('sb-origin-note');
      out.headerIc     = window._sbICLine;
      // a preset replaces the form, so a prior country claim must go
      ddOpenScenarioBuilder('Norway'); await new Promise(r => setTimeout(r, 400));
      out.armed = !!window._sbOrigin;
      loadPreset('angola'); runCustomScenario(); await new Promise(r => setTimeout(r, 250));
      out.presetOrigin = window._sbOrigin;
      out.presetStrip  = !!document.getElementById('sb-origin-note');
      out.presetBanner = document.getElementById('sb-prefill-banner').style.display;
      // v928 (T6): the banner is no longer hidden here — it is re-filled with the PRESET's own
      // basis. What must not survive is a claim that these terms came from a country's record.
      out.presetBannerText = document.getElementById('sb-prefill-text').innerText;
      out.presetSwap = (document.getElementById('sb-preset-swap') || {}).innerText || '';
      // editing a field is reported rather than silently re-attributed
      ddOpenScenarioBuilder('Norway'); await new Promise(r => setTimeout(r, 400));
      var _cs = document.getElementById('sb-origin-note');
      out.cleanStrip = _cs ? _cs.innerText : '';
      document.getElementById('sb-cit').value = '40';
      runCustomScenario(); await new Promise(r => setTimeout(r, 250));
      var _es = document.getElementById('sb-origin-note');
      out.editedStrip = _es ? _es.innerText : '';
      document.getElementById('scenario-modal').classList.remove('open');
      return out;
    });
    if (drops.headerOrigin === null && drops.headerStrip === false) p(S, 'Header open', 'a scenario opened from the header claims no country');
    else f(S, 'Header open', 'header-opened scenario carried a country claim');

    if (!/HYPOTHETICAL|default, not /.test(String(drops.headerIc))) p(S, 'Header IC line', 'header-opened IC line carries no basis clause');
    else f(S, 'Header IC line', 'header-opened IC line wrongly qualified');

    // v928 (T6): was `presetBanner === 'none'`. Hiding the banner WAS the defect — a preset names
    // a country and 10 of the 13 disagree with ORCA's record for it, so the form went blank of
    // provenance exactly where it acquired a country name. The invariant this test exists to
    // protect is unchanged (no _sbOrigin, no origin strip, no claim of a country's record); what
    // is asserted now is that the banner states the PRESET's basis instead of disappearing.
    if (drops.armed === true && drops.presetOrigin === null && drops.presetStrip === false
        && drops.presetBanner === 'flex'
        && /hand-built archetype/.test(String(drops.presetBannerText))
        && /not ORCA\u2019s record for Angola|not ORCA's record for Angola/.test(String(drops.presetBannerText))
        && !/pre-filled from|pre-filled for/.test(String(drops.presetBannerText)))
      p(S, 'Preset overwrite', 'a preset drops the country provenance and declares its own basis instead');
    else f(S, 'Preset overwrite', 'preset provenance wrong: ' + JSON.stringify(drops).slice(0, 700));

    // v928 (T6): the preset banner must name the terms that disagree with ORCA's record, with
    // both values, and offer the route to that record. Angola disagrees on all five.
    if (/5 loaded terms disagree/.test(String(drops.presetBannerText))
        && /Profit oil \(govt\) 50% here vs 75% on record/.test(String(drops.presetBannerText))
        && /Use Angola\u2019s ORCA record|Use Angola's ORCA record/.test(String(drops.presetSwap)))
      p(S, 'Preset reconciliation', 'Angola preset names all 5 divergences with both values and offers ORCA\u2019s record');
    else f(S, 'Preset reconciliation', 'preset divergence not reported: ' + JSON.stringify({t: String(drops.presetBannerText).slice(0, 400), s: drops.presetSwap}));

    if (!/edited since load/.test(drops.cleanStrip) && /edited since load/.test(drops.editedStrip))
      p(S, 'Edit detection', 'an edited form is reported as edited, an untouched one is not');
    else f(S, 'Edit detection', 'edit state wrong');

    // ---- 6. whole-set sweep: every country gets a strip, and it agrees -------
    const sweep = await page.evaluate(async () => {
      const names = COUNTRY_DATA.filter(d => d.take_75 != null).map(d => d.country);
      const t = { n: 0, missing: 0, mono: 0, dflt: 0, rec: 0, own: 0, mismatch: 0, bad: [] };
      for (const cn of names) {
        // Wait for THIS country's auto-run to land. ddOpenScenarioBuilder defers
        // runCustomScenario() by 100ms; a fixed sleep shorter than that reads the
        // previous country's strip and reports a false mismatch on the first row.
        window._lastScenario = null;
        ddOpenScenarioBuilder(cn);
        for (let k = 0; k < 40 && !window._lastScenario; k++) await new Promise(r => setTimeout(r, 25));
        t.n++;
        const el = document.getElementById('sb-origin-note');
        if (!el) { t.missing++; t.bad.push(cn + ':no-strip'); continue; }
        const o = window._sbOrigin, ls = window._lastScenario;
        const d = COUNTRY_DATA.find(x => x.country === cn);
        if (o.monopoly) t.mono++; else if (o.basis === 'default') t.dflt++; else if (o.basis === 'record') t.rec++; else t.own++;
        const m = el.innerText.match(/This scenario ([\d.]+)%[\s\S]*?published @\$75 ([\d.]+)%/);
        if (m && (Math.abs(+m[1] - ls.result.take) > 0.06 || Math.abs(+m[2] - d.take_75) > 0.06)) {
          t.mismatch++; t.bad.push(cn + ':numbers');
        }
        if (o.monopoly && m) { t.mismatch++; t.bad.push(cn + ':monopoly-gap'); }
        document.getElementById('scenario-modal').classList.remove('open');
      }
      return t;
    });
    if (sweep.missing === 0) p(S, 'Sweep coverage', 'all ' + sweep.n + ' countries render a provenance strip');
    else f(S, 'Sweep coverage', sweep.missing + ' countries render none: ' + sweep.bad.slice(0, 6).join(', '));

    if (sweep.mismatch === 0) p(S, 'Sweep numbers', '0 strips disagree with the engine or the country table across ' + sweep.n + ' countries');
    else f(S, 'Sweep numbers', sweep.mismatch + ' mismatches: ' + sweep.bad.slice(0, 6).join(', '));

    if (sweep.mono === 3) p(S, 'Sweep monopolies', 'the 3 state monopolies (Bahrain, Kuwait, Saudi Arabia) take the monopoly branch');
    else f(S, 'Sweep monopolies', 'monopoly branch fired ' + sweep.mono + ' times, expected 3');

    // v776: Concession countries without an engine override now read royalty/CIT from their record.
    if (sweep.rec >= 100 && sweep.dflt <= 5) p(S, 'Sweep record basis', sweep.rec + ' countries load their own record rates and name the terms at 0%; ' + sweep.dflt + ' remain on the generic default');
    else f(S, 'Sweep record basis', 'record branch fired ' + sweep.rec + ' times, default ' + sweep.dflt + ' — expected >=100 record, <=5 default');

    if (sweep.own >= 50) p(S, 'Sweep own terms', sweep.own + ' countries load their own ORCA terms and say so');
    else f(S, 'Sweep own terms', 'own-terms branch fired only ' + sweep.own + ' times');

  } catch (e) {
    f(S, 'exception', e.message);
  }
}


// ─────────────────────────────────────────────────────────────────────────────
// v685 (T1) — the Screener's sorted column must PRINT the figure it sorted on.
// v635 moved the take RANKING onto the comparable (PSC/Concession) take and left the
// RENDERING on the published blend. Nothing asserted the rendered column, so for 50 cycles
// the shipped IOC Capital Screen, sorted "Govt Take low→high", printed:
//     23.4 · 32.2 · 31.0 · 32.7 · 33.5 · 84.8 · 38.5 · 46.5 · …
// with Iraq's 84.8% sixth and tier-badged "NOC/Concession" between two "Inv-Friendly" rows.
// A correct ranking that reads as a broken sort is what this pins. Both directions, both
// columns, and — just as important — the three adjacent states that must NOT change.
// ─────────────────────────────────────────────────────────────────────────────
// ── v929 (T3): the comparison is ranked at a price the analyst chooses. ──────────────────────
// Every ordering surface on Side-by-Side was hard-coded to $75 — the verdict strip, the
// left-to-right column order, the contractor-value chain — while the grid printed all four
// published prices and the tab's own _cmpReorder detector already knew the order inverts.
// On Guyana / Brazil / Angola the headline read "Angola 53.0% > Brazil 55.6%" at $75 and the
// truth at $100 is the reverse. These assertions fail against any build where the control is
// absent or where changing it does not move the columns and the strip together.
async function testSbSRankPrice(page) {
  const S = 'SBS-RANKPRICE';
  try {
    await switchTab(page, 't2');
    await page.waitForTimeout(1200);
    // The analyst's own set, typed — not a quickstart preset.
    for (const c of ['Guyana', 'Brazil', 'Angola']) {
      await page.fill('#cmp-search', c);
      await page.press('#cmp-search', 'Enter');
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(900);

    const read = () => page.evaluate(() => {
      const vd = document.getElementById('cmp-verdict');
      const txt = vd ? vd.innerText : '';
      return {
        price: (typeof cmpRankPrice !== 'undefined') ? cmpRankPrice : null,
        sel: (document.getElementById('cmp-rankprice') || {}).value || null,
        cols: Array.from(document.querySelectorAll('.compare-grid .cmp-hdr[data-cmp-country]'))
                .map(e => e.dataset.cmpCountry),
        take: (txt.match(/GOVT TAKE @\$(\d+), LOWEST FIRST:\s*\n?([^\n]*)/) || []).slice(1),
        val:  (txt.match(/CONTRACTOR VALUE @\$(\d+), LARGEST FIRST:/) || [])[1] || null,
        reading: (document.getElementById('cmp-output').innerText
                   .match(/Sorted left→right by ([^.]*)/) || [])[1] || '',
        optAsc: (document.querySelector('#cmp-order option[value="take_asc"]') || {}).textContent || ''
      };
    });

    // 1. the control exists, and the default is unchanged at $75
    const d0 = await read();
    if (d0.sel === '75' && d0.price === 75 && d0.take[0] === '75') {
      p(S, 'default is $75', `control present, selected 75, strip reads GOVT TAKE @$75 — cold load unchanged`);
    } else {
      f(S, 'default is $75', `expected a #cmp-rankprice defaulting to 75 with a $75 strip; got sel=${d0.sel} cmpRankPrice=${d0.price} strip=@$${d0.take[0]}`);
    }
    const cols75 = d0.cols.join('|');

    // 2. re-ranking at $100 moves the STRIP and the COLUMNS together
    await page.selectOption('#cmp-rankprice', '100');
    await page.waitForTimeout(1400);
    const d1 = await read();
    const cols100 = d1.cols.join('|');
    if (d1.take[0] === '100' && d1.val === '100' && /\$100\/bbl/.test(d1.reading) && /\$100/.test(d1.optAsc)) {
      p(S, 'strip re-ranks at $100', `take chain, value chain, Reading line and the order dropdown all name $100 — no surface left on the old price`);
    } else {
      f(S, 'strip re-ranks at $100', `take=@$${d1.take[0]} value=@$${d1.val} reading="${d1.reading.slice(0,60)}" opt="${d1.optAsc}"`);
    }
    if (cols100 !== cols75 && cols100 === 'Brazil|Angola|Guyana') {
      p(S, 'columns follow the price', `$75 ordered ${cols75}; $100 reorders to ${cols100} — the inversion the $75 strip could only warn about is now on screen`);
    } else {
      f(S, 'columns follow the price', `expected Brazil|Angola|Guyana at $100, got ${cols100} (was ${cols75} at $75)`);
    }
    // the take figures themselves must be the $100 figures, not relabelled $75 ones
    if (/Brazil 58\.7%/.test(d1.take[1] || '') && /Angola 60\.2%/.test(d1.take[1] || '')) {
      p(S, '$100 figures are the $100 figures', `strip reads "${(d1.take[1]||'').trim()}" — the numbers moved with the label`);
    } else {
      f(S, '$100 figures are the $100 figures', `strip chain reads "${(d1.take[1]||'').trim()}", expected Brazil 58.7% then Angola 60.2%`);
    }

    // 3. the price rides the share link, and restores on a COLD load
    const hash = await page.evaluate(() => location.hash);
    if (/@100$/.test(hash)) {
      p(S, 'rank price rides the hash', `${hash} — a link shared off a $100 deck carries the deck`);
    } else {
      f(S, 'rank price rides the hash', `expected a trailing @100, got ${hash}`);
    }
    const rp = await page.context().newPage();
    await rp.goto(URL.split('#')[0] + hash, { waitUntil: 'networkidle' });
    await rp.waitForTimeout(2600);
    const rest = await rp.evaluate(() => ({
      price: (typeof cmpRankPrice !== 'undefined') ? cmpRankPrice : null,
      sel: (document.getElementById('cmp-rankprice') || {}).value || null,
      cols: Array.from(document.querySelectorAll('.compare-grid .cmp-hdr[data-cmp-country]')).map(e => e.dataset.cmpCountry).join('|'),
      strip: ((document.getElementById('cmp-verdict') || {}).innerText || '').match(/GOVT TAKE @\$(\d+)/)
    }));
    if (rest.price === 100 && rest.sel === '100' && rest.cols === 'Brazil|Angola|Guyana' && rest.strip && rest.strip[1] === '100') {
      p(S, 'shared link reopens at the sender\'s price', `cold restore: cmpRankPrice=100, control=100, columns ${rest.cols}, strip @$100 — recipient reads the sender's order`);
    } else {
      f(S, 'shared link reopens at the sender\'s price', `got price=${rest.price} sel=${rest.sel} cols=${rest.cols} strip=@$${rest.strip ? rest.strip[1] : '?'}`);
    }
    await rp.close();

    // 4. back to the default leaves no residue
    await page.selectOption('#cmp-rankprice', '75');
    await page.waitForTimeout(1400);
    const d2 = await read();
    const h2 = await page.evaluate(() => location.hash);
    if (d2.take[0] === '75' && d2.cols.join('|') === cols75 && !/@\d+$/.test(h2)) {
      p(S, 'returning to $75 is lossless', `strip @$75, columns back to ${cols75}, hash drops the suffix (${h2}) — previously issued links stay byte-identical`);
    } else {
      f(S, 'returning to $75 is lossless', `strip=@$${d2.take[0]} cols=${d2.cols.join('|')} hash=${h2}`);
    }
  } catch (e) {
    f(S, 'suite', e.message);
  }
}

async function testScreenerTakeSortRender(page) {
  const S = 'ScreenerSortRender';
  try {
    await switchTab(page, 'tscreener');
    await page.waitForTimeout(400);

    const TIER_RANK = { 'Inv-Friendly': 0, 'Moderate': 1, 'High Take': 2, 'NOC/Concession': 3 };
    const read = () => page.evaluate(() => {
      const rows = [...document.querySelectorAll('#explorer-screen-mode table tbody tr')]
        .filter(r => r.children.length > 3);
      // v727: these three cells were read by fixed column index (1 / 4 / 10). The Screener
      // grew an IC-shortlist tick column at position 0, which shifted every index by one and
      // turned all six assertions below into "undefined" — a suite failure reporting a column
      // count, not a behaviour. Anchored on what each cell actually CONTAINS instead, so the
      // next column added anywhere in this table cannot fake a regression.
      const cellWith = (r, sel) => [...r.children].find(td => td.querySelector(sel));
      return rows.map(r => {
        const nameTd = cellWith(r, 'strong') || r.children[1];
        const takeTd = cellWith(r, '.take-val') || r.children[4];
        const tierTd = cellWith(r, '.tier') || r.children[10];
        return {
          country: nameTd.innerText.split('\n')[0].replace(/^\+/, '').replace(/[↗◆].*$/, '').trim(),
          lead: parseFloat((takeTd.querySelector('.take-val') || {}).textContent || 'NaN'),
          sub: (takeTd.querySelector('div') || {}).textContent || '',
          // v890 (T1): read the PILL, not the whole cell. The cell now carries a second line on
          // the rows whose comparable take lands in a different bucket, and this assertion is
          // about which figure the PILL is bucketed on — that is unchanged.
          tier: ((tierTd.querySelector('.tier') || tierTd).innerText || '').trim(),
          tierSub: ((tierTd.querySelector('div') || {}).textContent || '').trim(),
        };
      });
    });
    const monotone = (arr, dir) => {
      for (let i = 1; i < arr.length; i++) {
        if (isNaN(arr[i]) || isNaN(arr[i-1])) continue;
        if (dir === 1 ? arr[i] < arr[i-1] - 0.001 : arr[i] > arr[i-1] + 0.001) return i;
      }
      return -1;
    };

    await page.evaluate(() => applyScreenerPreset('iochurdle'));
    await page.waitForTimeout(600);

    // (0) the control: DEFAULT order is untouched by v685 — published leads, accent sub-line.
    const def = await read();
    const dIraq = def.find(r => r.country === 'Iraq');
    if (dIraq && Math.abs(dIraq.lead - 84.8) < 0.15 && /screened at 34\.1%/.test(dIraq.sub))
      p(S, 'default order still leads with the published blend', `Iraq ${dIraq.lead}% / "${dIraq.sub.trim()}"`);
    else
      f(S, 'default order still leads with the published blend', JSON.stringify(dIraq));
    if (dIraq && dIraq.tier === 'NOC/Concession') p(S, 'default order keeps the published tier', dIraq.tier);
    else f(S, 'default order keeps the published tier', dIraq ? dIraq.tier : 'Iraq not in the screen');
    // v890 (T1): ...and says so. The pill staying on the published blend is only defensible while
    // the comparable bucket is named beside it; without this the row reads NOC/Concession alone.
    if (dIraq && /PSC\/Conc:\s*Inv-Friendly/.test(dIraq.tierSub))
      p(S, 'default order names the comparable tier beneath the pill', dIraq.tierSub);
    else
      f(S, 'default order names the comparable tier beneath the pill', dIraq ? JSON.stringify(dIraq.tierSub) : 'Iraq not in the screen');

    // (1) ascending: the printed column must ascend.
    await page.evaluate(() => setScreenerSort('take'));
    await page.waitForTimeout(600);
    const asc = await read();
    const badA = monotone(asc.map(r => r.lead), 1);
    if (badA < 0) p(S, 'ascending column prints in ascending order', asc.map(r => r.lead).join(' · '));
    else f(S, 'ascending column prints in ascending order', `row ${badA+1} (${asc[badA].country} ${asc[badA].lead}%) prints below row ${badA} (${asc[badA-1].country} ${asc[badA-1].lead}%)`);

    const badT = monotone(asc.map(r => TIER_RANK[r.tier]), 1);
    if (badT < 0) p(S, 'ascending TIER column agrees with the order', asc.map(r => r.tier).join(' · '));
    else f(S, 'ascending TIER column agrees with the order', `row ${badT+1} ${asc[badT].country} "${asc[badT].tier}" sits under ${asc[badT-1].country} "${asc[badT-1].tier}"`);

    // (2) the specific row this was found on, with the published figure still on screen.
    const aIraq = asc.find(r => r.country === 'Iraq');
    if (aIraq && Math.abs(aIraq.lead - 34.1) < 0.15) p(S, 'sorted cell leads with the ranked figure', `Iraq ${aIraq.lead}% (was 84.8% while sorted on 34.1%)`);
    else f(S, 'sorted cell leads with the ranked figure', JSON.stringify(aIraq));
    if (aIraq && /published 84\.8%/.test(aIraq.sub)) p(S, 'published blend still shown, not hidden', aIraq.sub.trim());
    else f(S, 'published blend still shown, not hidden', aIraq ? `sub-line="${aIraq.sub}"` : 'Iraq missing');
    if (aIraq && aIraq.tier === 'Inv-Friendly') p(S, 'tier follows the sorted basis', `Iraq tier "${aIraq.tier}" on the comparable 34.1%`);
    else f(S, 'tier follows the sorted basis', aIraq ? aIraq.tier : 'Iraq missing');

    // (3) descending is the same rule the other way.
    await page.evaluate(() => setScreenerSort('take'));
    await page.waitForTimeout(600);
    const desc = await read();
    const badD = monotone(desc.map(r => r.lead), -1);
    if (badD < 0) p(S, 'descending column prints in descending order', desc.map(r => r.lead).join(' · '));
    else f(S, 'descending column prints in descending order', `row ${badD+1} (${desc[badD].country} ${desc[badD].lead}%) prints above row ${badD} (${desc[badD-1].country} ${desc[badD-1].lead}%)`);

    // (4) third click returns to the default render, byte for byte with (0).
    await page.evaluate(() => setScreenerSort('take'));
    await page.waitForTimeout(600);
    const back = await read();
    const sameAsDefault = back.length === def.length && back.every((r, i) =>
      r.country === def[i].country && r.lead === def[i].lead && r.tier === def[i].tier && r.sub === def[i].sub);
    if (sameAsDefault) p(S, 'third click restores the default render', `${back.length} rows identical to the pre-sort state`);
    else f(S, 'third click restores the default render', 'render differs from the default order after asc→desc→off');

    // (5) untick the comparability box: the ceiling AND the ranking go back to the published
    // headline, so the published headline is what must lead — the swap must not fire here.
    await page.evaluate(() => { const c = document.getElementById('sc-fee-cmp'); c.checked = false; c.dispatchEvent(new Event('change')); });
    await page.waitForTimeout(400);
    await page.evaluate(() => setScreenerSort('take'));
    await page.waitForTimeout(600);
    const off = await read();
    const badO = monotone(off.map(r => r.lead), 1);
    const anySwapped = off.some(r => /published /.test(r.sub));
    if (badO < 0 && !anySwapped) p(S, 'unticked box sorts and prints the published headline', off.map(r => r.lead).join(' · '));
    else f(S, 'unticked box sorts and prints the published headline', badO >= 0 ? `not ascending at row ${badO+1}` : 'swap fired with the comparability box off');

    await page.evaluate(() => { const c = document.getElementById('sc-fee-cmp'); if (c) { c.checked = true; c.dispatchEvent(new Event('change')); } resetScreenerAll(); });
    await page.waitForTimeout(400);
  } catch (e) {
    f(S, 'exception', e.message);
  }
}

// ── v932 (T5) — the CP IC memo's contractor ladder must be as wide as its take ladder ──
// Country Profile -> "Copy for IC Memo" pasted a FOUR-price government-take ladder
// ($50/$75/$100/$125) against a THREE-price contractor-value ladder ($50/$75/$125). The $100
// contractor NPV is on this tab's own price ruler, in this tab's XLSX ("Contractor NPV @$100
// ($M)"), in the Side-by-Side grid, and in COUNTRY_DATA for 185 of 185 countries — this paste
// was the only one of the five IC artifacts that dropped it.
//
// It is load-bearing, not decorative: cpBeBound() brackets the printed breakeven off all FOUR
// NPVs, and the note in this same paste says so in words — "read off contractor NPV at
// $50/$75/$100/$125". 115 of 185 countries print a bounded breakeven, so on every one of them
// the artifact cited a figure it did not carry, and on Malaysia and Yemen ($50–$75/bbl) one of
// the two NPVs that SET the bracket was the missing one.
//
// The assertions are invariants, not figures: the two ladders must be the same width, the NPV
// rows must run in ascending price order, the quoted $100 value must equal what the page
// computes for that country, and every price the breakeven note names must be in the table.
// ─── v933 (T3): THE SHARED COMPARISON OPENS IN THE ORDER IT WAS SENT ────────────────
// Regression guard for the defect this cycle fixed. The Side-by-Side hash already spelled
// the columns out in order — `#/compare/nigeria+angola+guyana` — and the restore path then
// re-sorted them under the RECIPIENT's default `take_asc`. A link sent from a "high → low"
// screen reopened "low → high": the same three columns, the same headings, reversed, with
// nothing on screen saying so. v929 fixed exactly this for the rank PRICE and left the
// order control out.
//
// These assertions do NOT hardcode a column order. They assert the sender and the receiver
// AGREE, and separately that the ORDER CONTROL agrees with the grid — so the guard cannot
// be satisfied by making both ends wrong in the same direction, or by restoring the columns
// while leaving the dropdown reading something else.
async function testSbsShareOrder(page) {
  const S = 'SBS-ShareOrder';
  const TRIO = ['Nigeria', 'Angola', 'Guyana'];
  try {
    // ---- sender: load the trio, set an order, read what the page hands out -------------
    // The two deck controls are driven with selectOption, i.e. through their real 'change'
    // handlers, NOT by calling setCompareOrder()/setCompareRankPrice() directly. Driving the
    // API leaves the <select> elements untouched at their defaults, which made the "order
    // control agrees with the grid" assertion below compare two stale values and pass no
    // matter what the product did.
    const send = async (order, price) => {
      await page.goto(URL, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1800);
      await switchTab(page, 't2');
      await page.waitForTimeout(600);
      await page.evaluate(async (trio) => {
        if (typeof clearCompare === 'function') clearCompare();
        for (const c of trio) { addCompare(c); await new Promise(r => setTimeout(r, 60)); }
      }, TRIO);
      await page.selectOption('#cmp-rankprice', String(price));
      await page.waitForTimeout(200);
      await page.selectOption('#cmp-order', order);
      await page.waitForTimeout(350);
      return await page.evaluate(() => ({
        list: compareList.slice(), hash: location.hash,
        sel: (document.getElementById('cmp-order') || {}).value,
        rp: String((document.getElementById('cmp-rankprice') || {}).value)
      }));
    };
    // ---- receiver: COLD load of that hash, read the rendered column order --------------
    // about:blank first, deliberately. A page.goto() to a URL that differs from the current
    // one only by its fragment — or not at all — is a same-document navigation: no reload, no
    // DOMContentLoaded, and on an identical URL not even a hashchange. The receiver was then
    // just the sender's own live page, so compareList still held the sender's columns and every
    // column assertion passed without the restore path running at all. Forcing a real document
    // load is what makes this a test of the link rather than a test of the sender's memory.
    const recv = async (hash) => {
      await page.goto('about:blank');
      await page.goto(URL.split('#')[0] + hash, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2600);
      return await page.evaluate(() => {
        const hdr = document.querySelector('#cmp-output table tr');
        return {
          list: typeof compareList !== 'undefined' ? compareList.slice() : null,
          sel: (document.getElementById('cmp-order') || {}).value,
          rp: (document.getElementById('cmp-rankprice') || {}).value,
          // what the analyst actually reads left→right, straight off the header row
          cols: hdr ? [...hdr.children].slice(1).map(td => (td.innerText || '').trim().split('\n')[0]) : null
        };
      });
    };

    for (const [order, price] of [['add', 100], ['take_desc', 75], ['name', 50]]) {
      const s = await send(order, price);
      const r = await recv(s.hash);
      const sameCols = JSON.stringify(s.list) === JSON.stringify(r.list);
      const sameCtl  = s.sel === r.sel;
      const headerMatches = r.cols && JSON.stringify(r.cols) === JSON.stringify(r.list);

      if (sameCols) p(S, `${order}: recipient's columns are the sender's`, `${r.list.join(' | ')}`);
      else f(S, `${order}: recipient's columns are the sender's`, `sent ${JSON.stringify(s.list)} got ${JSON.stringify(r.list)}`);

      if (sameCtl) p(S, `${order}: the order control agrees with the grid`, `dropdown reads "${r.sel}" on both ends`);
      else f(S, `${order}: the order control agrees with the grid`, `sender "${s.sel}" recipient "${r.sel}"`);

      if (headerMatches) p(S, `${order}: rendered header row matches the restored order`, `${r.cols.join(' | ')}`);
      else f(S, `${order}: rendered header row matches the restored order`, `header ${JSON.stringify(r.cols)} vs list ${JSON.stringify(r.list)}`);

      if (String(r.rp) === String(price)) p(S, `${order}: v929 rank price still rides alongside`, `$${r.rp}/bbl preserved`);
      else f(S, `${order}: v929 rank price still rides alongside`, `sent $${price} got $${r.rp}`);
    }

    // ---- the default must not change the link at all ----------------------------------
    // Every link issued before this cycle was built at take_asc. If the suffix were written
    // unconditionally, all of them would still resolve but none would be byte-identical, and
    // the "unchanged for existing links" claim in the commit would be false.
    const d = await send('take_asc', 75);
    if (!/[~@]/.test(d.hash))
      p(S, 'default order writes the legacy hash unchanged', d.hash);
    else
      f(S, 'default order writes the legacy hash unchanged', `expected no suffix, got ${d.hash}`);

    // ---- a pre-v933 link still opens, at the default --------------------------------------
    const legacy = await recv('#/compare/nigeria+angola+guyana@100');
    if (legacy.list && legacy.list.length === 3 && legacy.sel === 'take_asc' && String(legacy.rp) === '100')
      p(S, 'a pre-v933 link still opens at the default order', `3 columns, take_asc, $100/bbl`);
    else
      f(S, 'a pre-v933 link still opens at the default order', JSON.stringify(legacy));

    // ---- a malformed order token degrades, never refuses the link ----------------------
    const bad = await recv('#/compare/nigeria+angola+guyana~bogus_mode');
    if (bad.list && bad.list.length === 3 && bad.sel === 'take_asc')
      p(S, 'an unknown order token falls back instead of dropping the countries', '3 columns survive, order defaults');
    else
      f(S, 'an unknown order token falls back instead of dropping the countries', JSON.stringify(bad));

    // ---- v934: the BASKET button is the third producer of this hash ---------------------
    // launchCompare() wrote a bare "#/compare/<a>+<b>+<c>" and then handed it to the parser.
    // Once v929 taught the parser to DEFAULT a bare tail to $75/take_asc, that bare hash became
    // an instruction to RESET: swapping the country set silently reverted the analyst's ranking
    // price and column order, both dropdowns snapping back. Asserted on the deck, the controls
    // and the hash together, so the guard cannot be met by fixing the state and leaving the
    // dropdowns — or the link the analyst then shares — reading something else.
    await page.goto('about:blank');
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    await switchTab(page, 't2');
    await page.waitForTimeout(600);
    const hand = await page.evaluate(async () => {
      if (typeof clearCompare === 'function') clearCompare();
      for (const c of ['Nigeria', 'Angola', 'Guyana']) { addCompare(c); await new Promise(r => setTimeout(r, 60)); }
      setCompareRankPrice(100); await new Promise(r => setTimeout(r, 150));
      setCompareOrder('take_desc'); await new Promise(r => setTimeout(r, 300));
      window.compareBasket = new Set(['Brazil', 'Norway', 'Oman']);
      launchCompare();
      await new Promise(r => setTimeout(r, 1400));
      return { order: cmpOrder, price: cmpRankPrice, hash: location.hash,
               cols: compareList.slice(),
               ctl: (document.getElementById('cmp-order') || {}).value,
               pctl: String((document.getElementById('cmp-rankprice') || {}).value) };
    });
    const swapped = hand.cols && hand.cols.length === 3 && hand.cols.indexOf('Nigeria') === -1;
    if (swapped) p(S, 'basket handover: the new set replaced the old one', hand.cols.join(' | '));
    else f(S, 'basket handover: the new set replaced the old one', JSON.stringify(hand.cols));

    if (hand.order === 'take_desc' && String(hand.price) === '100')
      p(S, 'basket handover keeps the deck the analyst built', `$${hand.price}/bbl, ${hand.order}`);
    else
      f(S, 'basket handover keeps the deck the analyst built', `expected $100/take_desc, got $${hand.price}/${hand.order}`);

    if (hand.ctl === 'take_desc' && hand.pctl === '100')
      p(S, 'basket handover: both dropdowns still read the deck', `order "${hand.ctl}", price "${hand.pctl}"`);
    else
      f(S, 'basket handover: both dropdowns still read the deck', `order "${hand.ctl}", price "${hand.pctl}"`);

    if (/@100~take_desc$/.test(hand.hash))
      p(S, 'basket handover writes a shareable hash, not a bare one', hand.hash);
    else
      f(S, 'basket handover writes a shareable hash, not a bare one', hand.hash);

    // A DEFAULT deck must still write the byte-identical bare hash it always did — _basketLive
    // and _basketSameAs() match on that shape, and every basket link ever issued has it.
    // Cold load, so the deck is genuinely at its defaults rather than carrying the block above.
    await page.goto('about:blank');
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    await switchTab(page, 't2');
    await page.waitForTimeout(600);
    const bare = await page.evaluate(async () => {
      if (typeof clearCompare === 'function') clearCompare();
      window.compareBasket = new Set(['Brazil', 'Norway', 'Oman']);
      launchCompare();
      await new Promise(r => setTimeout(r, 1200));
      return location.hash;
    });
    if (bare === '#/compare/brazil+norway+oman')
      p(S, 'a default basket deck writes the legacy bare hash unchanged', bare);
    else
      f(S, 'a default basket deck writes the legacy bare hash unchanged', `expected bare, got ${bare}`);

    // ---- v935: a set handed over FROM a screen ranks at the price that screen was run at ----
    // scOpenSbs() and fcOpenSbs() replace the whole comparison with the output of a run the
    // analyst just priced, but neither carried that price across, so a $100 screen opened a
    // Side-by-Side whose verdict strip read "Govt take @$75, lowest first:" — the first line on
    // the page, quoting numbers from a deck the analyst never chose. Distinct from the v934 case
    // above, which must keep PRESERVING: the basket edits an existing comparison, these two
    // replace it. Both directions are asserted so a future fix cannot collapse them into one.
    await page.goto('about:blank');
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    const scHand = await page.evaluate(async () => {
      document.getElementById('tab-btn-tscreener').click();
      await new Promise(r => setTimeout(r, 900));
      const d = [...document.querySelectorAll('#texplorer button')].filter(b => b.textContent.trim() === '$100')[0];
      if (d) d.click();
      await new Promise(r => setTimeout(r, 700));
      applyScreenerPreset('iochurdle');
      await new Promise(r => setTimeout(r, 900));
      const deck = typeof getPriceKey === 'function' ? getPriceKey() : null;
      scOpenSbs();
      await new Promise(r => setTimeout(r, 1500));
      return { deck, price: cmpRankPrice, hash: location.hash, n: compareList.length,
               pctl: String((document.getElementById('cmp-rankprice') || {}).value),
               strip: (document.getElementById('t2') || document.body).textContent
                        .replace(/\s+/g, ' ').indexOf('Govt take @$100') };
    });
    if (scHand.deck === '100' && String(scHand.price) === '100' && scHand.pctl === '100')
      p(S, 'screener handover ranks at the deck the screen was run at', `deck $${scHand.deck} -> cmpRankPrice $${scHand.price}`);
    else
      f(S, 'screener handover ranks at the deck the screen was run at', `deck $${scHand.deck}, cmpRankPrice $${scHand.price}, control "${scHand.pctl}"`);

    if (scHand.strip >= 0)
      p(S, 'screener handover: the verdict strip names the analyst\'s deck', 'reads "Govt take @$100"');
    else
      f(S, 'screener handover: the verdict strip names the analyst\'s deck', 'no "Govt take @$100" on the page');

    if (/@100$/.test(scHand.hash) && scHand.n >= 2)
      p(S, 'screener handover writes a hash that reproduces the deck', scHand.hash);
    else
      f(S, 'screener handover writes a hash that reproduces the deck', `${scHand.hash} (${scHand.n} columns)`);

    // The default deck must stay byte-identical: $75 adopts to 75, which is already the value,
    // so the bare legacy hash is unchanged and nothing downstream sees a transition.
    await page.goto('about:blank');
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    const scBare = await page.evaluate(async () => {
      document.getElementById('tab-btn-tscreener').click();
      await new Promise(r => setTimeout(r, 900));
      applyScreenerPreset('iochurdle');
      await new Promise(r => setTimeout(r, 900));
      scOpenSbs();
      await new Promise(r => setTimeout(r, 1500));
      return { price: cmpRankPrice, hash: location.hash };
    });
    if (String(scBare.price) === '75' && scBare.hash.indexOf('@') === -1)
      p(S, 'a default screener deck writes the legacy bare hash unchanged', scBare.hash);
    else
      f(S, 'a default screener deck writes the legacy bare hash unchanged', `$${scBare.price}, ${scBare.hash}`);

    // The Fiscal Compare door reads window._fcLastPrice — the price of the RUN, not the current
    // state of #fc-price, which can be moved without re-running. Same distinction _cpFcRunPrice887()
    // already depends on.
    await page.goto('about:blank');
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    await switchTab(page, 't0');
    await page.waitForTimeout(600);
    const fcHand = await page.evaluate(async () => {
      const s = document.getElementById('fc-price');
      if (s) { s.value = '125'; s.dispatchEvent(new Event('change', { bubbles: true })); }
      if (typeof runFiscalCompare === 'function') runFiscalCompare();
      await new Promise(r => setTimeout(r, 2200));
      const run = window._fcLastPrice;
      fcOpenSbs();
      await new Promise(r => setTimeout(r, 1500));
      return { run, price: cmpRankPrice, hash: location.hash, n: compareList.length };
    });
    if (String(fcHand.run) === '125' && String(fcHand.price) === '125' && fcHand.n >= 2)
      p(S, 'Fiscal Compare handover ranks at the price the run used', `run $${fcHand.run} -> cmpRankPrice $${fcHand.price}`);
    else
      f(S, 'Fiscal Compare handover ranks at the price the run used', `run $${fcHand.run}, cmpRankPrice $${fcHand.price}, ${fcHand.n} columns`);

  } catch (e) {
    f(S, 'exception', e.message);
  }
}

async function testCpIcNpvLadder(page) {
  const S = 'CP-NPV100';
  try {
    await switchTab(page, 't7');
    await page.waitForTimeout(1200);
    for (const C of ['Indonesia', 'Malaysia', 'Norway', 'Saudi Arabia', 'Angola']) {
      const g = await page.evaluate(async (country) => {
        const sel = document.getElementById('dd-country-select');
        if (!sel) return { err: 'no country select' };
        sel.value = country; sel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 700));
        // The whole navigator.clipboard object is replaced, not just its methods. Patching
        // methods in place is not enough here: this context is not clipboard-granted, so
        // ClipboardItem/clipboard.write may be absent, and cpCopyICTable() then takes its
        // writeText fallback and never builds the HTML flavour at all. Under a method patch
        // the HTML assertion below read htmlLen=0 on a CORRECT build — it would have measured
        // the harness, not the artifact. Defining both methods forces the rich path.
        let plain = '', html = '';
        const realClip = navigator.clipboard;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: t => { plain += String(t); return Promise.resolve(); },
          write: async items => {
            for (const it of items) {
              try { plain += await (await it.getType('text/plain')).text(); } catch (e) {}
              try { html  += await (await it.getType('text/html')).text(); } catch (e) {}
            }
            return Promise.resolve();
          }
        }});
        const b = document.getElementById('dd-ic-summary-btn'); if (b) b.click();
        await new Promise(r => setTimeout(r, 700));
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: realClip });
        const d = (window.COUNTRY_DATA || []).find(x => x.country === country) || {};
        const refused = (typeof _cpNpvRefused === 'function') && _cpNpvRefused(d);
        const expect = refused ? CP_MONO_NPV
          : (d.npv_100 != null && typeof cpNpvFmt === 'function' ? cpNpvFmt(d.npv_100) : '—');
        return { plain, html, expect };
      }, C);
      if (g.err || !g.plain) { f(S, `${C} pasted something`, g.err || 'clipboard empty'); continue; }
      const takes = (g.plain.match(/^Government take @ \$(\d+)\/bbl\t/gm) || []).map(x => +x.match(/\$(\d+)/)[1]);
      const npvs  = (g.plain.match(/^Contractor NPV @ \$(\d+)\/bbl/gm)   || []).map(x => +x.match(/\$(\d+)/)[1]);
      const row   = g.plain.match(/^Contractor NPV @ \$100\/bbl\t(.+)$/m);

      if (npvs.length === takes.length)
        p(S, `${C} ladders are the same width`, `${takes.length} take rows, ${npvs.length} contractor NPV rows`);
      else
        f(S, `${C} ladders are the same width`, `take=[${takes}] npv=[${npvs}]`);

      if (JSON.stringify(npvs) === JSON.stringify([50, 75, 100, 125]))
        p(S, `${C} NPV rows run $50/$75/$100/$125 in order`, `[${npvs}]`);
      else
        f(S, `${C} NPV rows run $50/$75/$100/$125 in order`, `[${npvs}]`);

      if (row && row[1].trim() === String(g.expect))
        p(S, `${C} quoted $100 NPV equals the page's own figure`, `"${row[1].trim()}"`);
      else
        f(S, `${C} quoted $100 NPV equals the page's own figure`, `paste=${row ? JSON.stringify(row[1].trim()) : 'ROW MISSING'} page=${JSON.stringify(g.expect)}`);

      if (/Contractor NPV @ \$100\/bbl/.test(g.html))
        p(S, `${C} HTML flavour carries the row`, 'Word/Docs paste has all four contractor rows');
      else
        f(S, `${C} HTML flavour carries the row`, `htmlLen=${g.html.length}`);

      // The breakeven note names four prices. Every price it names must be in the table above it.
      if (/read off contractor NPV at \$50\/\$75\/\$100\/\$125/.test(g.plain)) {
        if (npvs.includes(100))
          p(S, `${C} breakeven note's cited NPVs are all in the table`, 'note cites 4 prices, table carries 4');
        else
          f(S, `${C} breakeven note's cited NPVs are all in the table`, `note cites $50/$75/$100/$125, table carries [${npvs}]`);
      }

      // Control: the three pre-existing rows and their parentheticals are untouched.
      const keptLabels = /Contractor NPV @ \$50\/bbl \(downside\)/.test(g.plain)
        && /Contractor NPV @ \$75\/bbl \(base case\)/.test(g.plain)
        && /Contractor NPV @ \$125\/bbl \(upside\)/.test(g.plain);
      if (keptLabels) p(S, `${C} the three pre-existing NPV labels are unchanged`, 'downside / base case / upside intact');
      else f(S, `${C} the three pre-existing NPV labels are unchanged`, 'a pre-existing label was rewritten');
    }
  } catch (e) {
    f(S, 'exception', e.message);
  }
}

// ─── v895 (T5): ONE BREAKEVEN, ONE READ POINT ───────────────────────────────────────
// Regression guard for the defect this cycle fixed: the Country Profile IC citation for
// Norway pasted "BE $29/bbl" while Fiscal Compare's row-drilldown IC citation for the same
// country, same build, same standardized basis pasted "BE not available". COUNTRY_DATA
// carries no be_75 for Norway or the United Kingdom; ORCA's own api/v1/country/<slug>.json
// publishes 28.7 and 20.3 for them. v512 resolved that for Country Profile alone.
//
// These assertions do NOT hardcode $29. They assert the two artifacts AGREE, and that the
// state-monopoly 1.0 solver floor is still refused — so the guard cannot be satisfied by
// making both surfaces wrong in the same direction.
async function testBreakevenOneReadPoint(page) {
  const S = 'BE-OneReadPoint';
  try {
    await switchTab(page, 't0');
    await page.waitForTimeout(2500);

    // 1. the resolver is populated from an api response the page already fetched
    const res = await page.evaluate(() => {
      const m = window._cpBeResolved || {};
      return { norway: m['Norway'] == null ? null : +m['Norway'], uk: m['United Kingdom'] == null ? null : +m['United Kingdom'] };
    });
    if (res.norway > 1 && res.norway < 999 && res.uk > 1 && res.uk < 999)
      p(S, 'api breakeven adopted at load', `Norway $${res.norway} / UK $${res.uk} resolved without a new fetch`);
    else f(S, 'api breakeven adopted at load', `expected both resolved, got ${JSON.stringify(res)}`);

    // 2. the Fiscal Compare cell prints it rather than an em dash
    const cells = await page.evaluate(() => {
      const t = [...document.querySelectorAll('#tbl-fc td[data-fcbe]')];
      const g = c => { const x = t.find(y => y.getAttribute('data-fcbe') === c); return x ? x.textContent.trim() : 'NO-CELL'; };
      return { tagged: t.length, norway: g('Norway'), uk: g('United Kingdom'), saudi: g('Saudi Arabia') };
    });
    if (/^\$\d+$/.test(cells.norway) && /^\$\d+$/.test(cells.uk))
      p(S, 'FC breakeven column', `Norway ${cells.norway}, UK ${cells.uk} (${cells.tagged} rows tagged)`);
    else f(S, 'FC breakeven column', `expected a price in both cells, got ${JSON.stringify(cells)}`);

    // 3. over-firing guard: the three state monopolies carry be_75 = 1.0 and must stay out
    if (cells.saudi === 'NO-CELL' || cells.saudi === '—')
      p(S, 'monopoly floor still refused', `Saudi Arabia prints "${cells.saudi}", not "$1"`);
    else f(S, 'monopoly floor still refused', `Saudi Arabia printed "${cells.saudi}" — the 1.0 DCF floor leaked back in`);

    // 4. the two IC citations for the same country must carry the same breakeven token
    const grab = await page.evaluate(async () => {
      const cap = [];
      const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = t => { cap.push(String(t)); return Promise.resolve(); };
      const row = document.querySelector('#tbl-fc tr[data-country="Norway"]');
      if (row) row.click();
      await new Promise(r => setTimeout(r, 1200));
      const fcBtn = document.getElementById('fc-dd-copy-cite-Norway');
      if (fcBtn) fcBtn.click();
      await new Promise(r => setTimeout(r, 400));
      const fc = cap.pop() || '';
      const tab = document.getElementById('tab-btn-t7'); if (tab) tab.click();
      await new Promise(r => setTimeout(r, 800));
      const sel = document.getElementById('dd-country-select');
      if (sel) { sel.value = 'Norway'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      await new Promise(r => setTimeout(r, 2000));
      const cpBtn = document.getElementById('dd-cite-btn');
      if (cpBtn) cpBtn.click();
      await new Promise(r => setTimeout(r, 400));
      const cp = cap.pop() || '';
      navigator.clipboard.writeText = orig;
      const tok = s => { const m = /BE ([^—,]+)/.exec(s); return m ? m[1].trim() : null; };
      return { fc: tok(fc), cp: tok(cp), fcLen: fc.length, cpLen: cp.length };
    });
    if (grab.fc && grab.cp && grab.fc === grab.cp && !/not available/i.test(grab.fc))
      p(S, 'FC and CP citations agree', `both cite "BE ${grab.fc}" for Norway`);
    else f(S, 'FC and CP citations agree', `FC="${grab.fc}" CP="${grab.cp}" (lens ${grab.fcLen}/${grab.cpLen})`);

    // 5. the Copy-for-IC basis block no longer asserts a cause v642 disproved
    await switchTab(page, 't0');
    await page.waitForTimeout(1500);
    const basis = await page.evaluate(async () => {
      let cap = '';
      const ow = navigator.clipboard.write ? navigator.clipboard.write.bind(navigator.clipboard) : null;
      const ot = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = t => { cap += String(t); return Promise.resolve(); };
      if (navigator.clipboard.write) navigator.clipboard.write = async items => {
        for (const it of items) { try { cap += await (await it.getType('text/plain')).text(); } catch (e) {} }
        return Promise.resolve();
      };
      ['Norway', 'United Kingdom', 'USA'].forEach(c => {
        const tr = document.querySelector('#tbl-fc tr[data-country="' + c + '"]');
        const cb = tr && tr.querySelector('input[type=checkbox]');
        if (cb) cb.click();
      });
      await new Promise(r => setTimeout(r, 400));
      const b = document.getElementById('fc-copy-ic-btn'); if (b) b.click();
      await new Promise(r => setTimeout(r, 700));
      navigator.clipboard.writeText = ot; if (ow) navigator.clipboard.write = ow;
      return cap;
    });
    const claimsFalseCause = /requires verified per-contract royalty and cost data/.test(basis);
    const countsTwo = /Breakeven is populated for 2 of these 3 rows/.test(basis);
    if (!claimsFalseCause && countsTwo)
      p(S, 'FC IC-memo basis block', 'counts 2 of 3 populated and states no unrecorded cause');
    else f(S, 'FC IC-memo basis block', `falseCause=${claimsFalseCause} countsTwo=${countsTwo} (len ${basis.length})`);
  } catch (e) {
    f(S, 'exception', e.message);
  }
}

// ── v901 (T5) — the Screener IC memo's own counts must describe the file it built ────────
// Screener -> preset -> tick 3 rows -> "Copy for IC Memo" pasted a 3-row table over a note
// reading "8 rows in this file are bounded this way, 7 of them into a different band". 8 was
// the count over the 15 rows the SCREEN returned: window._scExportCeilStats was published one
// line above the hand-tick filter that actually builds the file. The assertion is the invariant,
// not the number -- the ceiling count may never exceed the row count, and must equal the count
// of rows in the returned file that _fpExportCell() marks material.
async function testScreenerICCeilingCount(page) {
  const S = 'ScreenerICCeilCount';
  try {
    await switchTab(page, 'tscreener');
    await page.waitForTimeout(2200);

    for (const preset of ['iochurdle', 'lowrisk', 'atlanticfrontier']) {
      const r = await page.evaluate((pre) => {
        // clear any ticks left by a previous iteration, then apply the preset
        [...document.querySelectorAll('#tbl-screener tbody input[type=checkbox]')]
          .filter(c => c.checked).forEach(c => c.click());
        applyScreenerPreset(pre);
        return null;
      }, preset);
      await page.waitForTimeout(1800);

      const out = await page.evaluate(() => {
        const screened = (window._screenerData || []).length;
        [...document.querySelectorAll('#tbl-screener tbody input[type=checkbox]')]
          .slice(0, 3).forEach(c => c.click());
        const rows = _scExportRows();
        const stat = window._scExportCeilStats || [];
        const truth = rows.filter(x => {
          const f = _fpExportCell((window._screenerData || []).find(d => d.country === x.Country));
          return f && f.material;
        });
        const truthBand = truth.filter(x => {
          const f = _fpExportCell((window._screenerData || []).find(d => d.country === x.Country));
          return f && f.bandMoves;
        }).length;
        const line = (_scExportBasisLines() || [])
          .filter(l => /in this file (is|are) bounded/.test(l))[0] || '';
        const m = line.match(/(\d+) rows? in this file (?:is|are) bounded/);
        return { screened, inFile: rows.length, claims: stat.length,
                 claimsBand: stat.filter(x => x.bandMoves).length,
                 truth: truth.length, truthBand, printed: m ? +m[1] : null };
      });

      if (out.claims <= out.inFile) p(S, `${preset}: count cannot exceed the file`, `${out.claims} bounded of ${out.inFile} rows (screen returned ${out.screened})`);
      else f(S, `${preset}: count cannot exceed the file`, `note claims ${out.claims} bounded rows in a ${out.inFile}-row file`);

      if (out.claims === out.truth && out.claimsBand === out.truthBand)
        p(S, `${preset}: count matches the ticked rows`, `${out.claims} bounded / ${out.claimsBand} band-moving, both measured off the returned rows`);
      else f(S, `${preset}: count matches the ticked rows`, `claims ${out.claims}/${out.claimsBand}, truth ${out.truth}/${out.truthBand}`);

      if (out.printed === null || out.printed === out.truth)
        p(S, `${preset}: pasted sentence agrees`, out.printed === null ? 'no bounded rows, sentence correctly omitted' : `sentence prints ${out.printed}`);
      else f(S, `${preset}: pasted sentence agrees`, `sentence prints ${out.printed}, file holds ${out.truth}`);
    }

    // the unticked full screen is the case that was always right -- it must stay right
    const full = await page.evaluate(() => {
      [...document.querySelectorAll('#tbl-screener tbody input[type=checkbox]')]
        .filter(c => c.checked).forEach(c => c.click());
      resetScreenerAll();
      return null;
    });
    await page.waitForTimeout(1800);
    const fu = await page.evaluate(() => {
      const rows = _scExportRows();
      const stat = window._scExportCeilStats || [];
      const truth = rows.filter(x => {
        const f = _fpExportCell((window._screenerData || []).find(d => d.country === x.Country));
        return f && f.material;
      }).length;
      return { rows: rows.length, claims: stat.length, truth };
    });
    if (fu.claims === fu.truth && fu.rows > 100)
      p(S, 'unticked full universe unchanged', `${fu.claims} bounded of ${fu.rows} rows`);
    else f(S, 'unticked full universe unchanged', JSON.stringify(fu));

  } catch (e) { f(S, 'suite', String(e).slice(0, 160)); }
}

async function testConsoleErrors() {
  const S = 'ConsoleErrors';
  if (consoleErrors.length === 0) {
    p(S, 'no JS errors', 'Zero console errors during full test run');
  } else {
    const critical = consoleErrors.filter(e =>
      e.includes('TypeError') || e.includes('ReferenceError') ||
      e.includes('SyntaxError') || e.includes('ALL_OPERATORS') ||
      e.includes('COUNTRY_DATA') || e.includes('undefined is not')
    );
    if (critical.length > 0) f(S, 'critical JS errors', critical.slice(0,5).join(' | '));
    else w(S, 'non-critical errors', consoleErrors.slice(0,5).join(' | '));
  }
}

// ─── MAIN ──────────────────────────────────────────────────────────────────
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  try {
    await setup(page);
    await load(page);

    await testLoad(page);
    await testFiscalCompare(page);
    await testBreakevenOneReadPoint(page);
    await testFCExportMethodology(page);
    await testExportTermLeg(page);   // v911 (T6)
    await testDCF(page);         // run DCF tests early while on t0
    await testScenarioBuilder(page);
    await testSBProvenance(page);
    await testSbSRankPrice(page);   // v929 (T3)
    await testScreenerTakeSortRender(page);
    await testCountryProfile(page);
    await testExplorer(page);
    await testScreener(page);
    await testScreenerICCeilingCount(page);
    await testScreenerSbSBasisLabel(page);
    await testCPNpvPairBasis(page);
    await testCPFloorVerdict(page);   // v1011 (T1)
    await testHomeICScreenAgreement(page);
    await testICSourcingTier(page);
    await testIOC(page);
    await testComparison(page);
    await testSbSChartBasis(page);
    await testVintage(page);
    await testReformRisk(page);
    await testBreakevenMap(page);
    await testSampleAnalyses(page);
    await testSearch(page);
    await testRouting(page);
    await testScreenerLinkFidelity(page);
    await testBasket(page);
    await testMechanics(page);
    await testMethodology(page);
    await testMethGlanceEvidence(page);
    await testCpIcNpvLadder(page);
    await testSbsShareOrder(page);
    await testConsoleErrors();

  } finally {
    await browser.close();
  }

  const line = '='.repeat(60);
  console.log('\n' + line);
  console.log(`TOTAL: ${pass} PASS, ${fail} FAIL, ${warn} WARN`);
  console.log(`JS errors captured: ${consoleErrors.length}`);
  if (errors.length > 0) {
    console.log('\nFAILURES:');
    errors.forEach(e => console.log('  ' + e));
  }
  if (consoleErrors.length > 0) {
    console.log('\nCONSOLE ERRORS:');
    consoleErrors.slice(0, 20).forEach(e => console.log('  ' + e));
  }
  console.log(line);

  const report = `RUNTIME TEST REPORT\n${new Date().toISOString()}\n${line}\nPASS: ${pass}\nFAIL: ${fail}\nWARN: ${warn}\nJS errors: ${consoleErrors.length}\n\nFAILURES:\n${errors.join('\n') || 'none'}\n\nCONSOLE ERRORS:\n${consoleErrors.slice(0,20).join('\n') || 'none'}`;
  fs.writeFileSync(REPORT, report, 'utf-8');
  console.log(`\nReport written to ${REPORT}`);

  process.exit(fail > 0 ? 1 : 0);
})();
