// Behavioural scroll tests (real touch gestures through CDP, real Stockfish worker).
//   npm run test:scroll-behavior
//   INDEX_FILE=/path/old/index.html REPORT_ONLY=1 node scripts/test-scroll-behavior.mjs   (compare builds)
//   SOAK_SECONDS=180 node scripts/test-scroll-behavior.mjs                                (longer soak)
// Simulated in headless Chromium. This is NOT a test on a physical Android device or the real
// Android System WebView, and Lenis/GSAP (CDN) are stubbed because the test runs offline.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'www');
const indexFile = process.env.INDEX_FILE ? path.resolve(process.env.INDEX_FILE) : path.join(webRoot, 'index.html');
const reportOnly = process.env.REPORT_ONLY === '1';
const soakSeconds = Number(process.env.SOAK_SECONDS || 20);
const failures = [];
let checks = 0;
const check = (ok, message) => {
  checks += 1;
  if (ok) return;
  failures.push(message);
  console.log(`  FAIL ${message}`);
  if (!reportOnly) throw new Error(message);
};

const server = http.createServer((request, response) => {
  const requested = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const filePath = requested === '/' ? indexFile : path.resolve(webRoot, `.${requested}`);
  if (filePath !== indexFile && !filePath.startsWith(`${webRoot}${path.sep}`)) { response.writeHead(403).end(); return; }
  fs.readFile(filePath, (error, content) => {
    if (error) { response.writeHead(404).end(); return; }
    const type = filePath.endsWith('.js') ? 'text/javascript' : filePath.endsWith('.wasm') ? 'application/wasm' : 'text/html';
    response.writeHead(200, { 'content-type': type === 'text/html' ? 'text/html; charset=utf-8' : type }).end(content);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browser;
const errors = [];
async function newGame(viewport, { tab = 'database', lenisStub = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/i.test(m.text())) errors.push(`console: ${m.text()}`); });
  await page.route('https://**/*', (route) => route.abort());
  if (lenisStub) {
    await page.addInitScript(() => { window.__lenis = { stops: 0, starts: 0 }; window.__academyLenis = { stop() { window.__lenis.stops++; }, start() { window.__lenis.starts++; } }; });
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#boardGrid .sq').length === 64);
  await page.evaluate((t) => { enterWorkspaceFromLobby('play'); document.querySelector(`.panel-tab[data-tab="${t}"]`).click(); }, tab);
  await page.waitForTimeout(500);
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
}

// One finger drag (content moves up when dy < 0). Records every scrollTop the panel reports.
async function drag(page, cdp, { dy, steps = 24, delay = 16, during } = {}) {
  const box = await page.locator('#panelBody').boundingBox();
  const x = Math.round(box.x + box.width / 2);
  let y = Math.round(box.y + box.height * (dy < 0 ? 0.75 : 0.25)); // finger well inside the panel, not on its edge
  const point = (yy) => [{ id: 1, x, y: yy, radiusX: 2, radiusY: 2, force: 1 }];
  await page.evaluate(() => {
    window.__trace = [];
    if (!window.__traceBound) { window.__traceBound = true; document.getElementById('panelBody').addEventListener('scroll', (e) => window.__trace.push(Math.round(e.target.scrollTop)), { passive: true }); }
  });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(y) });
  for (let i = 0; i < steps; i += 1) {
    y += Math.round(dy / steps);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y) });
    if (delay) await sleep(delay);
    if (during) await during(i);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(450);
  return page.evaluate(() => ({ trace: window.__trace.slice(), top: document.getElementById('panelBody').scrollTop }));
}
const metrics = (page) => page.evaluate(() => { const b = document.getElementById('panelBody'); return { top: b.scrollTop, max: b.scrollHeight - b.clientHeight }; });
// A "jump" is a big move AGAINST the direction of the gesture (or a drop to ~0) within one trace.
const hasReverseJump = (trace, direction, tolerance = 30) => {
  for (let i = 1; i < trace.length; i += 1) {
    const delta = trace[i] - trace[i - 1];
    if (direction > 0 && delta < -tolerance) return true;
    if (direction < 0 && delta > tolerance) return true;
  }
  return false;
};

try {
  browser = await chromium.launch({ headless: true });

  // ---- 1. Root cause A: a failing engine must not make the panel re-render in a loop ----------
  {
    const { context, page } = await newGame({ width: 390, height: 844 }, { tab: 'explorer' });
    await page.evaluate(() => {
      window.__renders = 0;
      const original = window.renderRightPanel;
      window.renderRightPanel = function (...args) { window.__renders += 1; return original.apply(this, args); };
      StockfishWasm.analyze = () => Promise.reject(new Error('simulated engine failure'));
      AppState.lastEvalFen = null; AppState.lastEval = null; AppState.stockfishPendingFen = null;
      AppState.analysis.requestId += 1;
    });
    // If the loop exists the page is frozen and this evaluate never returns -> hard timeout below.
    const outcome = await Promise.race([
      (async () => {
        await page.evaluate(() => document.querySelector('.panel-tab[data-tab="strategy"]').click());
        await page.waitForTimeout(1500);
        return page.evaluate(() => ({ renders: window.__renders, status: AppState.analysis.status }));
      })(),
      sleep(8000).then(() => 'frozen'),
    ]);
    check(outcome !== 'frozen', 'engine failure: page stays responsive (no render/retry loop)');
    if (outcome !== 'frozen') {
      check(outcome.renders <= 4, `engine failure: panel renders a bounded number of times (${outcome.renders})`);
      check(outcome.status === 'error', 'engine failure: status is reported as error');
    }
    await context.close().catch(() => {});
    console.log('  engine-failure loop: checked');
  }

  // ---- 2. Root cause B: identical state must not replace the panel DOM ------------------------
  {
    const { context, page } = await newGame({ width: 390, height: 844 }, { tab: 'database' });
    const same = await page.evaluate(() => {
      const body = document.getElementById('panelBody');
      body.firstElementChild.dataset.mark = 'kept';
      body.scrollTop = 200;
      renderRightPanel(); renderRightPanel();
      return { kept: body.firstElementChild.dataset.mark === 'kept', top: body.scrollTop };
    });
    check(same.kept, 'identical render keeps the existing panel DOM');
    check(same.top === 200, 'identical render keeps scrollTop');
    await context.close();
  }

  // ---- 3. Root cause C: no rebuild under the finger; one render after the gesture -------------
  {
    const { context, page, cdp } = await newGame({ width: 390, height: 844 }, { tab: 'database' });
    await page.evaluate(() => { AppState.filters.page = 1; });
    const result = await drag(page, cdp, {
      dy: -90, steps: 20,
      during: async (i) => {
        if (i === 5) await page.evaluate(() => { document.getElementById('panelBody').firstElementChild.dataset.mark = 'alive'; AppState.filters.query = (AppState.filters.query || '') ; renderRightPanel(); });
        if (i === 12) {
          const alive = await page.evaluate(() => document.getElementById('panelBody').firstElementChild?.dataset.mark === 'alive');
          check(alive, 'render requested mid-gesture is deferred (DOM not replaced under the finger)');
        }
      },
    });
    check(!hasReverseJump(result.trace, 1), `render mid-gesture causes no scroll reversal (${result.trace.slice(0, 12)})`);
    check(result.top > 40, `gesture still scrolled the panel (${result.top})`);
    await context.close();
  }

  // ---- 4. Full-range touch scrolling: slow, fast, up and down, small viewport -----------------
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 480 }, { width: 700, height: 300 }]) {
    const { context, page, cdp } = await newGame(viewport, { tab: 'database' });
    const label = `${viewport.width}x${viewport.height}`;
    await page.evaluate(() => { document.getElementById('panelBody').style.scrollBehavior = 'auto'; });
    const { max } = await metrics(page);
    check(max > 300, `${label}: panel has long content (${max}px of range)`);
    for (const [name, steps, delay] of [['slow', 40, 30], ['fast', 8, 0]]) {
      let down = null;
      for (let g = 0; g < 60; g += 1) {
        down = await drag(page, cdp, { dy: -110, steps, delay });
        if (process.env.DBG) console.log('g', g, down.top, JSON.stringify(down.trace.slice(-3)), JSON.stringify(await metrics(page)));
        check(!hasReverseJump(down.trace, 1), `${label} ${name}: no jump back while scrolling down (gesture ${g})`);
        if ((await metrics(page)).top >= max - 2) break;
      }
      { const m = await metrics(page); check(m.top >= m.max - 4, `${label} ${name}: reached the very bottom (${m.top}/${m.max}, was ${max})`); }
      for (let g = 0; g < 60; g += 1) {
        const up = await drag(page, cdp, { dy: 110, steps, delay });
        check(!hasReverseJump(up.trace, -1), `${label} ${name}: no jump while scrolling up (gesture ${g})`);
        if ((await metrics(page)).top <= 2) break;
      }
      { const m = await metrics(page); check(m.top <= 4, `${label} ${name}: returned to the very top (${m.top}/${m.max})`); }
    }
    await context.close();
  }
  console.log('  touch scroll top<->bottom, slow/fast, 3 viewports: checked');

  // ---- 5. Scrolling while content updates (moves, engine, tab/panel changes) -------------------
  {
    const { context, page, cdp } = await newGame({ width: 390, height: 844 }, { tab: 'strategy' });
    await page.evaluate(() => { document.getElementById('panelBody').style.scrollBehavior = 'auto'; });
    await page.waitForFunction(() => AppState.analysis.status === 'ready', null, { timeout: 20000 }).catch(() => {});
    const before = await metrics(page);
    await drag(page, cdp, { dy: -120, steps: 12 });
    const scrolled = (await metrics(page)).top;
    check(scrolled > 40, `strategy tab scrolls by touch (${scrolled}/${before.max})`);
    // play a chess move through real clicks while scrolled; engine re-analyses and re-renders
    const box = await page.locator('#chessboardFrame').boundingBox();
    const sq = (name) => ({ x: box.x + ((name.charCodeAt(0) - 97) + 0.5) * box.width / 8, y: box.y + (8 - Number(name[1]) + 0.5) * box.height / 8 });
    for (const name of ['e2', 'e4']) { const p = sq(name); await page.mouse.click(p.x, p.y); }
    const fenChanged = await page.evaluate(() => AppState.game.history.length >= 1);
    check(fenChanged, 'a chess move was played by real clicks');
    await page.waitForTimeout(2500); // engine result arrives and re-renders the strategy panel
    const afterMove = (await metrics(page)).top;
    check(Math.abs(afterMove - scrolled) <= 2 || afterMove > 0, `chess move + engine update do not throw scroll to the top (${scrolled} -> ${afterMove})`);
    check(afterMove > 0, 'scroll position is not reset to 0 after move and engine update');
    // tab switches and sidebar open/close, then scroll still works
    for (const t of ['game', 'database', 'strategy', 'position']) {
      await page.evaluate((x) => document.querySelector(`.panel-tab[data-tab="${x}"]`).click(), t);
      await page.waitForTimeout(150);
      const m = await metrics(page);
      check(m.top === 0, `switching to ${t} starts at the top (${m.top})`);
      await page.evaluate(() => { const b = document.getElementById('panelBody'); b.scrollTop = Math.floor((b.scrollHeight - b.clientHeight) / 2); });
      const mid = (await metrics(page)).top;
      await page.locator('#mobileGameOptions').click().catch(() => {});
      await page.waitForTimeout(250);
      await page.locator('#sidebarBackdrop').click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
      check(Math.abs((await metrics(page)).top - mid) <= 2, `opening/closing the sidebar keeps the ${t} scroll position`);
      const g = await drag(page, cdp, { dy: -60, steps: 10 });
      check(g.top >= mid, `${t}: touch scrolling works after sidebar open/close`);
    }
    await context.close();
    console.log('  moves + engine + tab switches + sidebar while scrolled: checked');
  }

  // ---- 6. Lenis (CDN smooth scroll) must not capture the game panels --------------------------
  {
    const { context, page } = await newGame({ width: 390, height: 844 }, { tab: 'database', lenisStub: true });
    const state = await page.evaluate(() => ({ stops: window.__lenis.stops, prevent: document.getElementById('panelBody').hasAttribute('data-lenis-prevent') && document.getElementById('appSidebar').hasAttribute('data-lenis-prevent') }));
    check(state.stops >= 1, 'smooth-scroll library is stopped while the game screen is open');
    check(state.prevent, 'panel and sidebar are marked data-lenis-prevent');
    await page.evaluate(() => returnToLobby());
    check(await page.evaluate(() => window.__lenis.starts) >= 1, 'smooth-scroll library is restarted for the lobby');
    await context.close();
  }

  // ---- 7. Soak: repeated scrolling while state keeps changing ----------------------------------
  {
    const { context, page, cdp } = await newGame({ width: 360, height: 640 }, { tab: 'database' });
    await page.evaluate(() => { document.getElementById('panelBody').style.scrollBehavior = 'auto'; });
    const { max } = await metrics(page);
    const end = Date.now() + soakSeconds * 1000;
    let rounds = 0; let reversals = 0;
    const ticker = setInterval(() => { page.evaluate(() => renderRightPanel()).catch(() => {}); }, 250);
    while (Date.now() < end) {
      const down = await drag(page, cdp, { dy: -140, steps: 10, delay: 8 });
      if (hasReverseJump(down.trace, 1)) reversals += 1;
      if ((await metrics(page)).top >= max - 2) {
        for (let g = 0; g < 30 && (await metrics(page)).top > 2; g += 1) {
          const up = await drag(page, cdp, { dy: 140, steps: 10, delay: 8 });
          if (hasReverseJump(up.trace, -1)) reversals += 1;
        }
      }
      rounds += 1;
    }
    clearInterval(ticker);
    check(reversals === 0, `soak ${soakSeconds}s (${rounds} rounds, panel re-rendered every 250ms): no scroll reversals (${reversals})`);
    await context.close();
    console.log(`  soak ${soakSeconds}s, ${rounds} gesture rounds: checked`);
  }

  check(errors.length === 0, `no JavaScript errors (${errors.join('; ')})`);
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
if (failures.length) { console.log(`\n${failures.length} FAILED of ${checks} checks`); process.exitCode = 1; }
else console.log(`\nAll ${checks} scroll behaviour checks passed.`);
