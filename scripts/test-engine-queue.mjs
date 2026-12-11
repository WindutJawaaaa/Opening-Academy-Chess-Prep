// Engine request queue: a stale background analysis must not block the bot, a timed-out search must not
// poison the next one, and bound lines must not be reported as exact scores.
// Simulated in headless Chromium with the real Stockfish WASM; no physical device.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'www');
const indexFile = process.env.INDEX_FILE ? path.resolve(process.env.INDEX_FILE) : path.join(webRoot, 'index.html');
const reportOnly = process.env.REPORT_ONLY === '1';
let checks = 0;
const failures = [];
const check = (ok, message) => {
  checks += 1;
  if (ok) return;
  failures.push(message);
  console.log(`  FAIL ${message}`);
  if (!reportOnly) throw new Error(message);
};

// A section that crashes (for example because the build under test lacks the feature) counts as a failure.
const section = async (run) => {
  try { await run(); } catch (error) {
    if (!reportOnly) throw error;
    failures.push(`section crashed: ${error.message.split('\n')[0]}`);
    console.log(`  FAIL section crashed: ${error.message.split('\n')[0]}`);
  }
};

const server = http.createServer((request, response) => {
  const requested = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const filePath = requested === '/' ? indexFile : path.resolve(webRoot, `.${requested}`);
  if (filePath !== indexFile && !filePath.startsWith(`${webRoot}${path.sep}`)) { response.writeHead(403).end(); return; }
  fs.readFile(filePath, (error, content) => {
    if (error) { response.writeHead(404).end(); return; }
    const type = filePath.endsWith('.js') ? 'text/javascript' : filePath.endsWith('.wasm') ? 'application/wasm' : 'text/html; charset=utf-8';
    response.writeHead(200, { 'content-type': type }).end(content);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const MID = 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2P1PN2/PP1NBPPP/R2Q1RK1 w - - 0 9';
const MID2 = 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2P1PN2/PP1NBPPP/R2Q1RK1 b - - 0 9';
let browser;

try {
  browser = await chromium.launch({ headless: true });
  const open = async (installClock) => {
    const context = await browser.newContext({ viewport: { width: 700, height: 400 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('https://**/*', (route) => route.abort());
    if (installClock) await page.clock.install();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof StockfishWasm !== 'undefined');
    return { context, page, errors };
  };

  // ---- 1. Stale analysis does not block the bot -----------------------------------------------
  await section(async () => {
    const { context, page, errors } = await open(false);
    const r = await page.evaluate(async ({ MID, MID2 }) => {
      await StockfishWasm.ensureReady();
      const out = {};
      let t = performance.now();
      const stale = StockfishWasm.analyze(MID, 26, 3, { interruptible: true }).then(() => 'finished', (e) => (e.superseded ? 'superseded' : 'error:' + e.message));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const botStart = performance.now();
      const bot = await StockfishWasm.chooseMove(MID2, 80, [], null);
      out.botMs = Math.round(performance.now() - botStart);
      out.bot = bot ? { uci: bot.uci, depth: bot.searchDepth } : null;
      out.stale = await stale;
      out.staleMs = Math.round(performance.now() - t);
      // engine still healthy afterwards, and the answer belongs to the position that was asked
      const next = await StockfishWasm.analyze(MID, 8, 2);
      out.next = { depth: next.depth, n: next.candidates.length, first: next.candidates[0]?.san };
      return out;
    }, { MID, MID2 });
    check(r.stale === 'superseded', `stale analysis is stopped on purpose (${r.stale})`);
    check(r.botMs < 2500, `bot answers quickly instead of waiting behind the stale analysis (${r.botMs} ms)`);
    check(r.bot && r.bot.depth >= 8, `bot search reached its depth (${JSON.stringify(r.bot)})`);
    check(r.next.depth >= 8 && r.next.n === 2, `next search is intact after an interruption (${JSON.stringify(r.next)})`);
    check(errors.length === 0, `no JavaScript errors (${errors.join(' | ')})`);
    console.log(`  stale 26-ply analysis ${r.stale}, bot reply took ${r.botMs} ms`);
    await context.close();
  });

  // ---- 2. Only the newest queued analysis runs ------------------------------------------------
  await section(async () => {
    const { context, page } = await open(false);
    const r = await page.evaluate(async ({ MID, MID2 }) => {
      await StockfishWasm.ensureReady();
      const settle = (promise) => promise.then(() => 'done', (e) => (e.superseded ? 'superseded' : 'error:' + e.message));
      const a = settle(StockfishWasm.analyze(MID, 24, 3, { interruptible: true }));
      const b = settle(StockfishWasm.analyze(MID2, 24, 3, { interruptible: true }));
      const t = performance.now();
      const c = StockfishWasm.analyze(MID, 8, 3, { interruptible: true });
      const result = await c;
      return { a: await a, b: await b, ms: Math.round(performance.now() - t), depth: result.depth, san: result.candidates[0]?.san };
    }, { MID, MID2 });
    check(r.a === 'superseded' && r.b === 'superseded', `older analyses are dropped (${r.a}, ${r.b})`);
    check(r.depth >= 8 && r.ms < 3000, `newest analysis runs at once (depth ${r.depth}, ${r.ms} ms)`);
    await context.close();
  });

  // ---- 3. A timed-out search does not poison the next search ----------------------------------
  await section(async () => {
    const { context, page, errors } = await open(true);
    await page.evaluate(() => StockfishWasm.ensureReady());
    await page.evaluate(({ MID }) => {
      window.__long = StockfishWasm.analyze(MID, 40, 1).then(() => 'finished', (e) => e.message);
    }, { MID });
    await page.waitForTimeout(500);
    await page.clock.fastForward(61000);
    const timedOut = await page.evaluate(() => window.__long);
    check(/timed out/.test(timedOut), `very long search times out (${timedOut})`);
    const after = await page.evaluate(async ({ MID2 }) => {
      const result = await StockfishWasm.analyze(MID2, 8, 3);
      const game = new ChessGame(MID2);
      return { depth: result.depth, n: result.candidates.length, legal: result.candidates.every((c) => new ChessGame(MID2).move({ from: c.from, to: c.to, promotion: c.promotion || undefined })) };
    }, { MID2 });
    check(after.depth >= 8 && after.n === 3 && after.legal, `search after a timeout returns its own full result, not a stale bestmove (${JSON.stringify(after)})`);
    check(errors.length === 0, `no JavaScript errors (${errors.join(' | ')})`);
    await context.close();
  });

  // ---- 4. The app does not treat a stopped analysis as an engine error ------------------------
  await section(async () => {
    const { context, page } = await open(false);
    await page.waitForFunction(() => document.querySelectorAll('#boardGrid .sq').length === 64);
    const r = await page.evaluate(async () => {
      enterWorkspaceFromLobby('play');
      AppState.analysis.active = true;
      AppState.analysis.depth = 30;
      AppState.analysis.errorFen = null;
      AppState.lastEvalFen = null;
      requestStockfishAnalysis(AppState.game.fen());
      await new Promise((resolve) => setTimeout(resolve, 400));
      await StockfishWasm.analyze(AppState.game.fen(), 8, 4); // something newer needs the engine
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { status: AppState.analysis.status, errorFen: AppState.analysis.errorFen, pending: AppState.stockfishPendingFen };
    });
    check(r.status !== 'error' && r.errorFen === null, `a stopped analysis is not shown as an error (${JSON.stringify(r)})`);
    check(r.pending === null, 'a stopped analysis releases its pending flag so it can be requested again');
    await context.close();
  });

  // ---- 5. Bot strength settings and mate labels -----------------------------------------------
  await section(async () => {
    const { context, page } = await open(false);
    const r = await page.evaluate(() => ({
      low: StockfishWasm.botSearchParams(20), medium: StockfishWasm.botSearchParams(60),
      advanced: StockfishWasm.botSearchParams(86), top: StockfishWasm.botSearchParams(100),
      m3: formatReviewEval(100000 - 3 * 100), mb: formatReviewEval(-(100000 - 2 * 100)), cp: formatReviewEval(135)
    }));
    check(r.low.depth < r.medium.depth && r.medium.depth < r.advanced.depth && r.advanced.depth < r.top.depth, `a stronger bot target searches deeper (${JSON.stringify([r.low, r.medium, r.advanced, r.top])})`);
    check(r.low.timeMs < r.medium.timeMs && r.medium.timeMs < r.advanced.timeMs && r.advanced.timeMs < r.top.timeMs && r.top.timeMs <= 15000, `bot search has progressively stronger bounded time budgets (${JSON.stringify([r.low.timeMs, r.medium.timeMs, r.advanced.timeMs, r.top.timeMs])})`);
    check(r.m3 === 'Mate in 3 for White' && r.mb === 'Mate in 2 for Black' && r.cp === '+1.35', `mate scores show the distance (${r.m3} / ${r.mb} / ${r.cp})`);
    await context.close();
  });
} finally {
  if (browser) await browser.close();
  server.close();
}

console.log(`\n${failures.length ? `${failures.length} FAILED of ${checks}` : `All ${checks} engine queue checks passed.`}`);
if (failures.length) process.exitCode = 1;
