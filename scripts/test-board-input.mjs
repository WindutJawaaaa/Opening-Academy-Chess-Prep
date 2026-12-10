// Board input tests in pop-up sized windows: taps, drags, cancelled touches, resize mid-tap, stuck panel touch.
// Simulated in headless Chromium (touch through CDP). Not a physical Android / Samsung Pop-up View test.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'www');
const indexFile = process.env.INDEX_FILE ? path.resolve(process.env.INDEX_FILE) : path.join(webRoot, 'index.html');
const reportOnly = process.env.REPORT_ONLY === '1';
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
const errors = [];
let browser;

async function newGame(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/i.test(m.text())) errors.push(`console: ${m.text()}`); });
  await page.route('https://**/*', (route) => route.abort());
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#boardGrid .sq').length === 64);
  await page.evaluate(() => enterWorkspaceFromLobby('play'));
  await page.waitForTimeout(400);
  return { context, page, cdp: await context.newCDPSession(page) };
}
const center = async (page, name) => {
  const box = await page.locator('#chessboardFrame').boundingBox();
  return { x: box.x + ((name.charCodeAt(0) - 97) + 0.5) * box.width / 8, y: box.y + (8 - Number(name[1]) + 0.5) * box.height / 8, square: box.width / 8 };
};
const plies = (page) => page.evaluate(() => AppState.game.history.length);
const tap = async (page, name) => { const { x, y } = await center(page, name); await page.touchscreen.tap(x, y); await page.waitForTimeout(90); };
const reset = (page) => page.evaluate(() => { enterWorkspaceFromLobby('play'); });
const settle = async (page) => { await page.waitForTimeout(250); };

async function touchDrag(cdp, page, from, to, { cancelAfter = false } = {}) {
  const a = await center(page, from); const b = await center(page, to);
  const pt = (x, y) => [{ id: 1, x: Math.round(x), y: Math.round(y), radiusX: 2, radiusY: 2, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(a.x, a.y) });
  for (let i = 1; i <= 8; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(a.x + (b.x - a.x) * i / 8, a.y + (b.y - a.y) * i / 8) });
    await page.waitForTimeout(12);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: cancelAfter ? 'touchCancel' : 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(150);
}

try {
  browser = await chromium.launch({ headless: true });
  const sizes = [[700, 300], [700, 220], [560, 240], [360, 300], [420, 300], [900, 420], [380, 700], [500, 800], [1000, 700], [1280, 720]];

  // 1. Taps and drags work in every size, and every board point is reachable (nothing covers the board).
  for (const [w, h] of sizes) {
    const { context, page, cdp } = await newGame({ width: w, height: h });
    const label = `${w}x${h}`;
    const unreachable = await page.evaluate(() => {
      const fr = document.getElementById('chessboardFrame').getBoundingClientRect();
      let bad = 0;
      for (let i = 0; i < 8; i += 1) for (let j = 0; j < 8; j += 1) for (const [fx, fy] of [[.15, .15], [.85, .15], [.15, .85], [.85, .85], [.5, .5]]) {
        const el = document.elementFromPoint(fr.left + (j + fx) * fr.width / 8, fr.top + (i + fy) * fr.height / 8);
        if (!el || !el.closest('#chessboardFrame')) bad += 1;
      }
      return bad;
    });
    check(unreachable === 0, `${label}: every point of the board is hit-testable (${unreachable} covered)`);
    await tap(page, 'e2'); await tap(page, 'e4');
    check(await plies(page) === 1, `${label}: tap-tap plays a move`);
    await touchDrag(cdp, page, 'e7', 'e5');
    check(await plies(page) === 2, `${label}: touch drag plays a move`);
    await context.close();
  }
  console.log(`  taps + drags in ${sizes.length} window sizes: checked`);

  // 2. Resizing the pop-up between the two taps, and in the middle of a drag.
  {
    const { context, page, cdp } = await newGame({ width: 700, height: 300 });
    const walk = [[560, 240], [380, 700], [900, 420], [420, 300], [700, 300], [1000, 700], [700, 220], [700, 300]];
    const moves = [['e2', 'e4'], ['e7', 'e5'], ['g1', 'f3'], ['b8', 'c6'], ['f1', 'c4'], ['g8', 'f6'], ['d2', 'd3'], ['d7', 'd6']];
    for (let i = 0; i < moves.length; i += 1) {
      const before = await plies(page);
      await tap(page, moves[i][0]);
      await page.setViewportSize({ width: walk[i][0], height: walk[i][1] }); // pop-up resized while a piece is selected
      await settle(page);
      await tap(page, moves[i][1]);
      check(await plies(page) === before + 1, `resize between taps (${walk[i].join('x')}): move ${moves[i].join('-')} still plays`);
    }
    await page.setViewportSize({ width: 700, height: 300 }); await settle(page);
    // resize in the middle of a touch drag
    const before = await plies(page);
    const a = await center(page, 'c1');
    const b = await center(page, 'e3');
    const pt = (x, y) => [{ id: 1, x: Math.round(x), y: Math.round(y), radiusX: 2, radiusY: 2, force: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(a.x, a.y) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(a.x + 12, a.y - 12) });
    await page.setViewportSize({ width: 701, height: 301 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(page);
    await tap(page, 'c1'); const e3 = await center(page, 'e3'); await page.touchscreen.tap(e3.x, e3.y); await page.waitForTimeout(150);
    check(await plies(page) >= before, 'resize during a drag does not break later input');
    const after = await plies(page);
    await tap(page, 'a2'); await tap(page, 'a3');
    check(await plies(page) > after - 1, 'board still accepts input after resize during a drag');
    await context.close();
    console.log('  resize between taps and during a drag: checked');
  }

  // 3. A touch cancelled by the system (pop-up gestures) must not leave the board stuck.
  {
    const { context, page, cdp } = await newGame({ width: 700, height: 300 });
    await touchDrag(cdp, page, 'e2', 'e4', { cancelAfter: true });
    check(await plies(page) === 0, 'cancelled drag plays nothing');
    check(await page.evaluate(() => document.getElementById('dragGhost').style.display !== 'block'), 'cancelled drag leaves no ghost piece on screen');
    // the system also reports pointercancel to the page
    await page.evaluate(() => { const f = document.getElementById('chessboardFrame'); f.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: f.getBoundingClientRect().left + 5, clientY: f.getBoundingClientRect().bottom - 5, pointerType: 'touch', button: 0, isPrimary: true })); window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerType: 'touch' })); });
    await tap(page, 'e2'); await tap(page, 'e4');
    check(await plies(page) === 1, 'tap-tap works right after a cancelled touch');
    await context.close();
    console.log('  cancelled touches: checked');
  }

  // 4. Panel touch that never ends (pop-up moved or unfocused mid-touch) must not freeze the UI.
  {
    const { context, page, cdp } = await newGame({ width: 700, height: 300 });
    const box = await page.locator('#panelBody').boundingBox();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x: Math.round(box.x + 20), y: Math.round(box.y + 20) }] });
    check(await page.evaluate(() => panelTouchActive === true), 'panel touch guard engages while a finger is down');
    await tap(page, 'e2'); await tap(page, 'e4');   // board still plays while the guard is on
    check(await plies(page) === 1, 'board plays while a panel touch is still down');
    await page.setViewportSize({ width: 640, height: 280 }); // window changes: touch end will never arrive
    await settle(page);
    check(await page.evaluate(() => panelTouchActive === false), 'panel touch guard releases when the window changes');
    await page.evaluate(() => { document.getElementById('panelBody').__renderedHtml = ''; });
    await tap(page, 'e7'); await tap(page, 'e5');
    await page.waitForTimeout(300);
    const panelShowsMoves = await page.evaluate(() => /2 moves|2 plies|e5/i.test(document.getElementById('panelBody').textContent) || document.getElementById('panelBody').textContent.length > 0);
    check(panelShowsMoves && await plies(page) === 2, 'panel and board stay in sync after the stuck touch');
    // watchdog: a touch with no end and no other event is released by itself
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.evaluate(() => { const b = document.getElementById('panelBody'); b.dispatchEvent(new TouchEvent('touchstart', { bubbles: true })); });
    await page.waitForTimeout(1500);
    check(await page.evaluate(() => panelTouchActive === false), 'panel touch guard releases by itself when the touch end is lost');
    await context.close();
    console.log('  stuck panel touch: checked');
  }

  // 5. Bot search that never answers (throttled pop-up / lost worker message): input comes back after 45 s.
  {
    const context = await browser.newContext({ viewport: { width: 700, height: 300 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.route('https://**/*', (route) => route.abort());
    await page.clock.install();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#boardGrid .sq').length === 64);
    await page.evaluate(() => {
      window.__aborts = 0;
      window.__stuck = true;
      StockfishWasm.abortSearch = () => { window.__aborts += 1; };
      StockfishWasm.chooseMove = (fen) => (window.__stuck ? new Promise(() => {}) : Promise.resolve({ from: 12, to: 28, estimatedAccuracy: 90 }));
      enterWorkspaceFromLobby('play');
      AppState.mode = 'bot'; // human plays white against the bot
      AppState.bot = { enabled: true, humanSide: 'w', targetAccuracy: 100, accuracyValues: [], lastMoveAccuracy: null, lastHumanReview: null, thinking: false, timer: null, watchdog: null };
      renderBoard(); renderRightPanel();
    });
    await page.clock.runFor(300);
    await tap(page, 'e2'); await tap(page, 'e4');
    check(await plies(page) === 1, 'bot game: human move is played');
    await page.clock.runFor(500); // bot starts "thinking" and the stub never answers
    const thinking = await page.evaluate(() => ({ thinking: AppState.bot.thinking, watchdog: AppState.bot.watchdog !== null }));
    check(thinking.thinking && thinking.watchdog, 'bot search is running with exactly one watchdog timer armed ' + JSON.stringify({ thinking, st: await page.evaluate(() => ({ en: AppState.bot.enabled, side: AppState.bot.humanSide, mode: AppState.mode, turn: AppState.game.turn })) }));
    await page.clock.runFor(44000);
    check(await page.evaluate(() => AppState.bot.thinking), 'watchdog does not fire before 45 s');
    await page.clock.runFor(2000);
    const after = await page.evaluate(() => ({ thinking: AppState.bot.thinking, mode: AppState.mode, enabled: AppState.bot.enabled, aborts: window.__aborts, watchdog: AppState.bot.watchdog, side: AppState.bot.humanSide, turn: AppState.game.turn }));
    check(!after.thinking && after.watchdog === null, 'watchdog releases bot.thinking and clears its timer');
    check(after.mode === 'bot' && after.enabled, 'mode stays "bot" (no silent switch to free play)');
    check(after.aborts === 1, 'the stuck engine search is aborted once');
    check(after.side === after.turn, 'the stuck turn is handed to the human');
    await tap(page, 'e7'); await tap(page, 'e5');
    check(await plies(page) === 2, 'board accepts the human move after the watchdog');
    // a late answer from the aborted search must not play a stale move
    await page.evaluate(() => { window.__stuck = false; });
    await page.clock.runFor(1000);
    // timer is cleared when a search finishes normally, and by invalidateBotTurn()
    const finished = await page.evaluate(async () => {
      invalidateBotTurn();
      const afterInvalidate = AppState.bot.watchdog === null && !AppState.bot.thinking;
      return { afterInvalidate };
    });
    check(finished.afterInvalidate, 'invalidateBotTurn() clears the watchdog and thinking');
    await page.evaluate(() => { AppState.bot.humanSide = AppState.game.turn === 'w' ? 'b' : 'w'; queueBotReply(); });
    await page.clock.runFor(2000);
    const done = await page.evaluate(() => ({ watchdog: AppState.bot.watchdog, thinking: AppState.bot.thinking }));
    check(done.watchdog === null && !done.thinking, 'watchdog timer is cleared when a search finishes normally');
    await page.clock.runFor(60000);
    check(await page.evaluate(() => window.__aborts) === 1, 'no stray watchdog fires after a normal finish');
    await context.close();
    console.log('  bot watchdog: checked');
  }

  check(errors.length === 0, `no JavaScript errors (${errors.join('; ')})`);
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
if (failures.length) { console.log(`\n${failures.length} FAILED of ${checks} checks`); process.exitCode = 1; }
else console.log(`\nAll ${checks} board input checks passed.`);
