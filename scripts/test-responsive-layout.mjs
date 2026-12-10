// Responsive board-size regression test (Android pop-up / floating window, portrait, landscape,
// small screens, multi-window, desktop).
//
//   npm run test:responsive
//   INDEX_FILE=/path/to/other/index.html node scripts/test-responsive-layout.mjs   (compare builds)
//   REPORT_ONLY=1 ...   keep going after a failed check and print every failure (before/after runs)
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
function check(condition, message) {
  checks += 1;
  if (condition) return;
  failures.push(message);
  if (!reportOnly) throw new Error(message);
}

const server = http.createServer((request, response) => {
  const requestedPath = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const filePath = requestedPath === '/' ? indexFile : path.resolve(webRoot, `.${requestedPath}`);
  if (filePath !== indexFile && !filePath.startsWith(`${webRoot}${path.sep}`)) {
    response.writeHead(403).end();
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) { response.writeHead(404).end(); return; }
    const type = filePath.endsWith('.js') ? 'text/javascript'
      : filePath.endsWith('.wasm') ? 'application/wasm' : 'text/html';
    response.writeHead(200, { 'content-type': type === 'text/html' ? 'text/html; charset=utf-8' : type }).end(content);
  });
});
server.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const frames = (page, count = 2) => page.evaluate((n) => new Promise((resolve) => {
  const step = (left) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
  step(n);
}), count);

// Wait until the board rectangle stops changing (several frames in a row).
async function settle(page) {
  let previous = '';
  let stable = 0;
  for (let i = 0; i < 60 && stable < 4; i += 1) {
    await frames(page, 1);
    const current = await page.evaluate(() => {
      const r = document.querySelector('#chessboardFrame').getBoundingClientRect();
      return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10)).join(',');
    });
    stable = current === previous ? stable + 1 : 0;
    previous = current;
    if (!stable) await page.waitForTimeout(15);
  }
}

async function openPage(context, viewportSize, { openGame = 'class' } = {}) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|net::ERR/i.test(message.text())) {
      errors.push(`console.error: ${message.text()}`);
    }
  });
  await page.route('https://**/*', (route) => route.abort());
  await page.setViewportSize(viewportSize);
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#boardGrid .sq').length === 64);
  if (openGame === 'real') {
    await page.evaluate(() => enterWorkspaceFromLobby('play'));
  } else {
    await page.evaluate(() => document.body.classList.add('workspace-open'));
  }
  await settle(page);
  page.errors = errors;
  return page;
}

const snapshot = (page) => page.evaluate(() => {
  const rect = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const style = getComputedStyle(element);
    const r = element.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom,
      visible: style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0 };
  };
  const html = document.documentElement;
  const workspace = document.querySelector('#mainWorkspace');
  const workspaceStyle = getComputedStyle(workspace);
  const classes = [...document.body.classList];
  const mode = classes.includes('compact-workspace') ? 'landscape'
    : classes.includes('compact-portrait-workspace') ? 'portrait' : 'desktop';
  const panelWidth = document.querySelector('#rightPanel').getBoundingClientRect().width;
  return {
    mode,
    viewport: { width: html.clientWidth, height: html.clientHeight },
    board: rect('#chessboardFrame'),
    stage: rect('.board-stage-row'),
    column: rect('#boardColumn'),
    workspace: rect('#mainWorkspace'),
    panel: rect('#rightPanel'),
    toolbar: rect('.board-controls'),
    nav: rect('.mobile-game-nav'),
    topbar: rect('.mobile-topbar'),
    topPlayer: rect('#topPlayerBar'),
    bottomPlayer: rect('#bottomPlayerBar'),
    evalBar: rect('.eval-bar-wrap'),
    workspaceInner: {
      width: workspace.clientWidth - Number.parseFloat(workspaceStyle.paddingLeft) - Number.parseFloat(workspaceStyle.paddingRight),
      gap: Number.parseFloat(workspaceStyle.columnGap) || 0,
      paddingRight: Number.parseFloat(workspaceStyle.paddingRight) || 0,
    },
    panelWidth,
    scroll: { x: html.scrollWidth - html.clientWidth, y: html.scrollHeight - html.clientHeight,
      bodyX: document.body.scrollWidth - document.body.clientWidth },
    scale: window.visualViewport?.scale ?? 1,
    cells: (() => {
      const rects = [...document.querySelectorAll('#boardGrid .sq')].map((el) => el.getBoundingClientRect());
      if (!rects.length) return null;
      return { count: rects.length,
        hmin: Math.min(...rects.map((r) => r.height)), hmax: Math.max(...rects.map((r) => r.height)),
        wmin: Math.min(...rects.map((r) => r.width)), wmax: Math.max(...rects.map((r) => r.width)),
        bottom: Math.max(...rects.map((r) => r.bottom)), right: Math.max(...rects.map((r) => r.right)) };
    })(),
  };
});

// Independent oracle for "largest square that fits": built from the surrounding elements, never from
// the stage rectangle or from any stored size.
function maxSquare(s) {
  const strips = (s.topPlayer.visible ? s.topPlayer.height : 0) + (s.bottomPlayer.visible ? s.bottomPlayer.height : 0);
  if (s.mode === 'landscape') {
    const panelMin = Math.round(Math.min(160, Math.max(140, s.viewport.width * 0.18)));
    const width = s.workspaceInner.width - s.workspaceInner.gap - panelMin;
    return Math.floor(Math.min(width, s.column.height - strips));
  }
  if (s.mode === 'portrait') return Math.floor(Math.min(s.column.width, s.column.height - strips));
  const evalWidth = s.evalBar?.visible ? s.evalBar.width + 8 : 0;
  return Math.floor(Math.min(s.stage.width - evalWidth, s.stage.height));
}

function assertLayout(s, label, { expectMode } = {}) {
  const { board, viewport } = s;
  check(board.visible && board.width > 0, `${label}: board is visible`);
  if (expectMode) check(s.mode === expectMode, `${label}: layout mode is ${expectMode} (got ${s.mode})`);
  check(Math.abs(board.width - board.height) <= 1, `${label}: board is square (${board.width}x${board.height})`);
  check(board.x >= -1 && board.right <= viewport.width + 1, `${label}: board inside viewport width (x ${board.x}..${board.right} of ${viewport.width})`);
  check(board.y >= -1 && board.bottom <= viewport.height + 1, `${label}: board inside viewport height (y ${board.y}..${board.bottom} of ${viewport.height})`);
  // Every square is the same size and the last rank is not pushed out of (or squeezed inside) the board.
  const c = s.cells;
  check(c && c.count === 64, `${label}: all 64 squares exist`);
  if (c) {
    check(c.hmax - c.hmin <= 0.6 && c.wmax - c.wmin <= 0.6, `${label}: all squares are the same size (${c.wmin.toFixed(1)}-${c.wmax.toFixed(1)} wide, ${c.hmin.toFixed(1)}-${c.hmax.toFixed(1)} high)`);
    check(Math.abs(c.hmin - board.height / 8) <= 0.6 && Math.abs(c.wmin - board.width / 8) <= 0.6, `${label}: squares are exactly 1/8 of the board`);
    check(c.bottom <= board.bottom + 0.6 && c.right <= board.right + 0.6, `${label}: the last rank and file are inside the board (not cut off)`);
  }
  check(s.scroll.x <= 1 && s.scroll.bodyX <= 1, `${label}: no horizontal overflow (${s.scroll.x})`);
  check(s.scroll.y <= 1, `${label}: no vertical overflow (${s.scroll.y})`);
  check(s.scale === 1, `${label}: viewport scale unchanged`);
  // Board stays inside its stage and column (no clipping).
  check(board.x >= s.stage.x - 1 && board.right <= s.stage.right + 1 && board.y >= s.stage.y - 1 && board.bottom <= s.stage.bottom + 1,
    `${label}: board is not clipped by its stage`);
  // No collisions.
  if (s.panel.visible && s.mode !== 'portrait') {
    check(board.right <= s.panel.x + 1, `${label}: board does not touch the right panel (${board.right} vs ${s.panel.x})`);
  }
  if (s.panel.visible && s.mode === 'portrait') {
    check(board.bottom <= s.panel.y + 1, `${label}: board stays above the panel (${board.bottom} vs ${s.panel.y})`);
  }
  if (s.nav.visible) check(board.bottom <= s.nav.y + 1, `${label}: board does not overlap the bottom toolbar`);
  if (s.topbar.visible) check(board.y >= s.topbar.bottom - 1, `${label}: board is below the top bar`);
  if (s.toolbar.visible) check(board.bottom <= s.toolbar.y + 1, `${label}: board does not overlap the board toolbar`);
  if (s.topPlayer.visible) check(board.y >= s.topPlayer.bottom - 1, `${label}: board does not overlap the top player strip`);
  if (s.bottomPlayer.visible) check(board.bottom <= s.bottomPlayer.y + 1, `${label}: board does not overlap the bottom player strip`);
  if (s.evalBar?.visible) check(board.x >= s.evalBar.right - 1, `${label}: board does not overlap the eval bar`);
  if (s.panel.visible) {
    check(s.panel.right <= viewport.width + 1 && s.panel.bottom <= viewport.height + 1,
      `${label}: right panel stays inside the window ${JSON.stringify({ p: s.panel, v: s.viewport, mode: s.mode })}`);
  }
  // Size: as large as the layout allows, and one dimension is fully used (no miscalculated slack).
  const ideal = maxSquare(s);
  check(Math.abs(board.width - ideal) <= 2, `${label}: board ${Math.round(board.width)}px is the maximum square (${ideal}px) for the ${s.mode} area`);
  const slackW = s.mode === 'landscape' ? s.workspaceInner.width - s.workspaceInner.gap - s.panelWidth + (s.panelWidth - Math.min(160, Math.max(140, viewport.width * 0.18))) - board.width
    : s.mode === 'portrait' ? s.column.width - board.width : s.stage.width - (s.evalBar?.visible ? s.evalBar.width + 8 : 0) - board.width;
  const slackH = s.mode === 'landscape' || s.mode === 'portrait'
    ? s.column.height - ((s.topPlayer.visible ? s.topPlayer.height : 0) + (s.bottomPlayer.visible ? s.bottomPlayer.height : 0)) - board.height
    : s.stage.height - board.height;
  check(Math.min(slackW, slackH) <= 2, `${label}: board uses all space in at least one direction (spare ${Math.round(slackW)}px wide, ${Math.round(slackH)}px high)`);
  if (s.mode === 'landscape') {
    check(s.panelWidth >= 138, `${label}: right panel keeps a usable width (${Math.round(s.panelWidth)}px)`);
    // The panel may not leave a wide dead strip while the board is height-limited.
    const dead = viewport.width - s.workspaceInner.paddingRight - s.panel.right;
    check(s.panelWidth >= 419 || dead <= (viewport.width - board.width - s.panelWidth) / 2 + 6,
      `${label}: spare window width is shared, not left as one dead strip`);
  }
}

const fresh = {};
async function freshBoardSize(browser, viewport) {
  const key = `${viewport.width}x${viewport.height}`;
  if (fresh[key]) return fresh[key];
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const page = await openPage(context, viewport);
  const result = (await snapshot(page)).board;
  fresh[key] = { width: result.width, height: result.height };
  await context.close();
  return fresh[key];
}

async function dispatchSwipe(cdp, rect) {
  const x = Math.round(rect.x + rect.width * 0.6);
  const y = Math.round(rect.y + rect.height * 0.75);
  const distance = Math.max(20, Math.min(80, Math.floor(rect.height * 0.55)));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y, radiusX: 2, radiusY: 2, force: 1 }] });
  await new Promise((resolve) => setTimeout(resolve, 16));
  for (const step of [0.35, 0.7, 1]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x, y: y - Math.floor(distance * step), radiusX: 2, radiusY: 2, force: 1 }] });
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function dispatchNestedScroll(page, rect) {
  const x = Math.round(rect.x + rect.width * 0.6);
  const y = Math.round(rect.y + rect.height * 0.75);
  const distance = Math.max(50, Math.min(100, Math.floor(rect.height * 0.7)));
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, distance);
}

async function waitForScroll(page, selector) {
  try {
    await page.waitForFunction((target) => {
      const element = document.querySelector(target);
      return element && element.scrollTop > 0;
    }, selector, { timeout: 1000 });
    return true;
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
    return false;
  }
}

const longPanelContent = () => {
  const panel = document.getElementById('panelBody');
  panel.innerHTML = `
    <div class="analysis-line">${'Engine analysis and candidate moves. '.repeat(60)}</div>
    <div class="game-studio-list">${Array.from({ length: 90 }, (_, i) => `<button class="game-studio-move">Move ${i + 1}</button>`).join('')}</div>
    <div class="review-move-list">${Array.from({ length: 90 }, (_, i) => `<button class="review-move-row">${i + 1}. Nf3 - review notes</button>`).join('')}</div>
    <div class="editor-fields-grid">${Array.from({ length: 12 }, (_, i) => `<label>Editor field ${i + 1}<input value="e4"></label>`).join('')}</div>
    <div style="height:1200px">Long panel content</div>`;
  panel.scrollTop = 0;
};

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const newContext = (viewport) => browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true });

  // ---------------------------------------------------------------- 1. static viewport matrix
  // Includes the Android pop-up sizes from the bug report (about 700x300 and shorter).
  const matrix = [
    { width: 700, height: 300, mode: 'landscape' },   // reported pop-up size
    { width: 700, height: 260, mode: 'landscape' },   // shorter pop-up
    { width: 700, height: 220, mode: 'landscape' },
    { width: 600, height: 250, mode: 'landscape' },
    { width: 560, height: 200, mode: 'landscape' },
    { width: 800, height: 400, mode: 'landscape' },
    { width: 650, height: 320, mode: 'landscape' },
    { width: 500, height: 350, mode: 'landscape' },
    { width: 900, height: 500, mode: 'landscape' },
    { width: 1000, height: 420, mode: 'landscape' },
    { width: 360, height: 300, mode: 'landscape' },   // narrow AND short pop-up
    { width: 420, height: 360, mode: 'landscape' },
    { width: 380, height: 600, mode: 'portrait' },
    { width: 320, height: 480, mode: 'portrait' },
    { width: 390, height: 844, mode: 'portrait' },
    { width: 360, height: 640, mode: 'portrait' },
    { width: 540, height: 800, mode: 'portrait' },    // tall pop-up wider than 480
    { width: 700, height: 900, mode: 'portrait' },
    { width: 820, height: 1180, mode: 'portrait' },   // tablet portrait
    { width: 1280, height: 720, mode: 'desktop' },
    { width: 1440, height: 900, mode: 'desktop' },
  ];
  const context = await newContext(matrix[0]);
  const page = await openPage(context, matrix[0]);
  const cdp = await context.newCDPSession(page);
  for (const viewport of matrix) {
    const label = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await settle(page);
    const s = await snapshot(page);
    assertLayout(s, label, { expectMode: viewport.mode });
    const reference = await freshBoardSize(browser, viewport);
    check(Math.abs(s.board.width - reference.width) <= 1,
      `${label}: board ${Math.round(s.board.width)}px equals a fresh load (${Math.round(reference.width)}px), not stuck on an earlier size`);
    console.log(`  ${label.padEnd(10)} ${s.mode.padEnd(9)} board ${Math.round(s.board.width)}px  max ${maxSquare(s)}px  panel ${Math.round(s.panelWidth)}px  overflow ${s.scroll.x}x${s.scroll.y}`);
  }

  // ---------------------------------------------------------------- 1b. mode choice is arithmetic: guard it against the real layouts
  // The app picks landscape/portrait by estimate (it must not switch layouts on the live DOM; that
  // broke native scrolling). Here the layouts ARE forced by hand, to prove the estimate still matches.
  {
    const probe = await openPage(await newContext({ width: 800, height: 400 }), { width: 800, height: 400 });
    let worst = 0; let compared = 0;
    for (const w of [320, 360, 400, 480, 560, 700, 780, 900, 980]) {
      for (const h of [200, 260, 300, 360, 420, 421, 480, 560, 700, 900]) {
        await probe.setViewportSize({ width: w, height: h });
        await settle(probe);
        const real = await probe.evaluate(({ w: W, h: H }) => {
          const out = {};
          for (const mode of ['landscape', 'portrait']) {
            for (const el of [document.documentElement, document.body]) {
              el.classList.remove('compact-workspace', 'compact-portrait-workspace', 'compact-short-workspace');
              el.classList.add(mode === 'landscape' ? 'compact-workspace' : 'compact-portrait-workspace');
              if (mode === 'landscape' && H <= 420) el.classList.add('compact-short-workspace');
            }
            const stage = document.querySelector('.board-stage-row');
            const ws = document.getElementById('mainWorkspace');
            const cs = getComputedStyle(ws);
            const panelMin = Math.round(Math.min(160, Math.max(140, W * 0.18)));
            const availW = mode === 'landscape' ? ws.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.columnGap) - panelMin : stage.clientWidth;
            out[mode] = Math.floor(Math.min(availW, stage.clientHeight));
          }
          out.estimate = { landscape: window.__estimateBoard('landscape', W, H), portrait: window.__estimateBoard('portrait', W, H) };
          return out;
        }, { w, h });
        for (const mode of ['landscape', 'portrait']) {
          const diff = Math.abs(real[mode] - real.estimate[mode]);
          worst = Math.max(worst, diff);
          compared += 1;
          check(diff <= 2 || real[mode] <= 0 && real.estimate[mode] <= 0, `${w}x${h}: ${mode} estimate ${real.estimate[mode]}px matches the real layout ${real[mode]}px`);
        }
      }
    }
    console.log(`  mode estimate vs real layouts: ${compared} comparisons, worst difference ${worst}px`);
    await probe.close();
  }

  // ---------------------------------------------------------------- 2. touch / scroll / controls (regression)
  const interactionViewports = [
    { width: 800, height: 400 }, { width: 700, height: 300 }, { width: 600, height: 300 },
    { width: 500, height: 350 }, { width: 380, height: 600 }, { width: 320, height: 480 },
  ];
  for (const viewport of interactionViewports) {
    const label = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);
    await settle(page);
    await page.evaluate(longPanelContent);
    await settle(page);
    const before = (await snapshot(page)).board.width;
    check((await page.locator('#panelBody').evaluate((e) => e.scrollHeight > e.clientHeight)), `${label}: panel has a scroll range`);

    await page.evaluate(() => {
      document.querySelector('#chessboardFrame').addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'touch') window.__boardTouch = true;
      });
      window.__boardTouch = false;
    });
    await dispatchSwipe(cdp, await page.locator('#chessboardFrame').boundingBox());
    const touch = await page.evaluate(() => ({ received: window.__boardTouch === true, scroll: document.documentElement.scrollTop }));
    check(touch.received, `${label}: chessboard receives touch input`);
    check(touch.scroll === 0, `${label}: board gesture does not scroll the page`);

    const firstBefore = await page.locator('#boardGrid .sq').first().getAttribute('data-sq');
    await page.locator('#mobileGameFlip').click();
    check(await page.locator('#boardGrid .sq').first().getAttribute('data-sq') !== firstBefore, `${label}: Flip control works`);
    await page.locator('#mobileGameFlip').click();
    await page.locator('#mobileGameOptions').click();
    check(await page.locator('#appSidebar').evaluate((e) => e.classList.contains('open')), `${label}: Options opens the sidebar`);
    await page.locator('#sidebarBackdrop').click({ force: true });
    await page.waitForFunction(() => document.querySelector('#appSidebar').getBoundingClientRect().right <= 0);

    const panel = page.locator('#panelBody');
    await panel.evaluate((e) => { e.scrollTop = 0; });
    await dispatchSwipe(cdp, await panel.boundingBox());
    check(await panel.evaluate((e) => e.scrollTop > 0), `${label}: one-finger panel scrolling works`);

    for (const selector of ['.game-studio-list', '.review-move-list']) {
      // Bring the list into view and measure it in the same task (panel may be re-flowed by app motion).
      await page.waitForTimeout(300);
      const measureList = (sel, scroll) => page.evaluate(([selector2, doScroll]) => {
        const body = document.querySelector('#panelBody');
        const element = document.querySelector(selector2);
        if (!element) return null;
        if (doScroll) {
          body.style.scrollBehavior = 'auto'; body.style.overflowAnchor = 'none';
          body.scrollTo({ top: body.scrollTop + element.getBoundingClientRect().top - body.getBoundingClientRect().top, behavior: 'instant' });
          element.scrollTop = 0;
        }
        const l = element.getBoundingClientRect();
        const pb = body.getBoundingClientRect();
        const top = Math.max(l.y, pb.y);
        return { x: l.x, y: top, width: l.width, height: Math.min(l.bottom, pb.bottom) - top };
      }, [sel, scroll]);
      // The app may re-render the panel on its own (engine status); re-inject the long content if so.
      for (let tries = 0; tries < 4 && !(await measureList(selector, true)); tries += 1) await page.evaluate(longPanelContent);
      await page.waitForTimeout(250);
      let visible = await measureList(selector, false);
      if (!visible) { await page.evaluate(longPanelContent); await measureList(selector, true); await page.waitForTimeout(250); visible = await measureList(selector, false); }
      check(visible?.height > 20, `${label}: ${selector} has a visible touch scroll area ${JSON.stringify(visible)}`);
      const panelScrollBefore = await page.locator('#panelBody').evaluate((element) => element.scrollTop);
      await dispatchNestedScroll(page, visible);
      check(await waitForScroll(page, selector), `${label}: ${selector} scrolls independently`);
      const panelScrollAfter = await page.locator('#panelBody').evaluate((element) => element.scrollTop);
      check(Math.abs(panelScrollAfter - panelScrollBefore) <= 1, `${label}: ${selector} scrolling does not move the surrounding panel`);
    }

    for (const tab of ['game', 'position', 'strategy']) {
      await page.locator(`.panel-tab[data-tab="${tab}"]`).evaluate((e) => e.click());
      await settle(page);
      const s = await snapshot(page);
      check(Math.abs(s.board.width - before) <= 1, `${label}: ${tab} tab leaves board size stable (${Math.round(before)} -> ${Math.round(s.board.width)})`);
      assertLayout(s, `${label} ${tab} tab`);
    }

    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'responsive-focus-input';
      document.getElementById('panelBody').append(input);
      input.focus();
    });
    const input = await page.evaluate(() => ({ size: Number.parseFloat(getComputedStyle(document.getElementById('responsive-focus-input')).fontSize), scale: window.visualViewport?.scale ?? 1 }));
    check(input.size >= 16 && input.scale === 1, `${label}: focused text input uses >=16px and does not zoom`);
    await page.evaluate(() => document.getElementById('responsive-focus-input')?.remove());
    console.log(`  interaction ${label}: ok`);
  }

  // ---------------------------------------------------------------- 3. pop-up resized many times, no reload
  // Deterministic pseudo-random sizes across every regime, including very short and very narrow.
  let seed = 20240607;
  const random = (min, max) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return Math.floor(min + (seed / 4294967296) * (max - min + 1)); };
  const manyResizes = [];
  for (let i = 0; i < 70; i += 1) {
    const kind = i % 5;
    manyResizes.push(kind === 0 ? { width: random(560, 1000), height: random(180, 420) }
      : kind === 1 ? { width: random(300, 479), height: random(200, 900) }
      : kind === 2 ? { width: random(480, 980), height: random(500, 1000) }
      : kind === 3 ? { width: random(981, 1500), height: random(300, 560) }
      : { width: random(981, 1500), height: random(561, 1000) });
  }
  const stress = await openPage(await newContext(manyResizes[0]), manyResizes[0], { openGame: 'real' });
  let index = 0;
  for (const viewport of manyResizes) {
    index += 1;
    await stress.setViewportSize(viewport);
    await settle(stress);
    const s = await snapshot(stress);
    const label = `resize #${index} ${viewport.width}x${viewport.height}`;
    assertLayout(s, label);
    const reference = await freshBoardSize(browser, viewport);
    check(Math.abs(s.board.width - reference.width) <= 1,
      `${label}: ${Math.round(s.board.width)}px != fresh load ${Math.round(reference.width)}px (stale size)`);
  }
  // Rapid-fire: several size changes back to back without waiting in between.
  for (let round = 0; round < 8; round += 1) {
    const burst = [random(300, 1300), random(200, 900)].length && Array.from({ length: 6 }, () => ({ width: random(300, 1300), height: random(200, 900) }));
    for (const viewport of burst) await stress.setViewportSize(viewport);
    await settle(stress);
    const last = burst.at(-1);
    const s = await snapshot(stress);
    assertLayout(s, `burst #${round + 1} ending ${last.width}x${last.height}`);
    const reference = await freshBoardSize(browser, last);
    check(Math.abs(s.board.width - reference.width) <= 1, `burst #${round + 1}: final board ${Math.round(s.board.width)}px equals a fresh load (${Math.round(reference.width)}px)`);
  }
  console.log(`  ${manyResizes.length} sequential resizes + 8 rapid bursts without reload: ok`);

  // ---------------------------------------------------------------- 4. landscape -> portrait -> landscape, shrink -> grow -> original
  const roundTrips = [
    [{ width: 700, height: 300 }, { width: 300, height: 700 }],
    [{ width: 800, height: 400 }, { width: 380, height: 700 }],
    [{ width: 700, height: 300 }, { width: 1000, height: 700 }],
    [{ width: 700, height: 300 }, { width: 700, height: 150 }],
    [{ width: 700, height: 300 }, { width: 400, height: 200 }],
    [{ width: 1280, height: 720 }, { width: 700, height: 300 }],
  ];
  for (const [home, away] of roundTrips) {
    const label = `${home.width}x${home.height} -> ${away.width}x${away.height} -> back`;
    await stress.setViewportSize(home); await settle(stress);
    const first = await snapshot(stress);
    await stress.setViewportSize(away); await settle(stress);
    assertLayout(await snapshot(stress), `${label} (away)`);
    await stress.setViewportSize(home); await settle(stress);
    const back = await snapshot(stress);
    assertLayout(back, `${label} (back)`);
    check(Math.abs(back.board.width - first.board.width) <= 1 && back.mode === first.mode,
      `${label}: board returns to ${Math.round(first.board.width)}px (got ${Math.round(back.board.width)}px)`);
  }
  console.log(`  ${roundTrips.length} round trips (incl. landscape -> portrait -> landscape): ok`);

  // ---------------------------------------------------------------- 5. resizing while a real game is open and being played
  const game = await openPage(await newContext({ width: 700, height: 300 }), { width: 700, height: 300 }, { openGame: 'real' });
  const gameSizes = [{ width: 700, height: 300 }, { width: 560, height: 240 }, { width: 380, height: 700 }, { width: 900, height: 460 }, { width: 700, height: 300 }];
  // Real clicks on the board squares (white at the bottom), so layout and hit-testing are exercised together.
  const playMove = async (from, to) => {
    await game.evaluate(() => { AppState.selectedSq = -1; });
    const box = await game.locator('#chessboardFrame').boundingBox();
    const point = (name) => ({
      x: box.x + ((name.charCodeAt(0) - 97) + 0.5) * (box.width / 8),
      y: box.y + (8 - Number(name[1]) + 0.5) * (box.height / 8),
    });
    for (const name of [from, to]) {
      const { x, y } = point(name);
      await game.mouse.click(x, y);
    }
  };
  const moves = [['e2', 'e4'], ['e7', 'e5'], ['g1', 'f3'], ['b8', 'c6']];
  const startFen = await game.evaluate(() => AppState.game.fen());
  let step = 0;
  for (const viewport of gameSizes) {
    await game.setViewportSize(viewport);
    const [from, to] = moves[step % moves.length];
    step += 1;
    await playMove(from, to); // move while the window is changing
    await settle(game);
    const s = await snapshot(game);
    assertLayout(s, `game open ${viewport.width}x${viewport.height} after move ${step}`);
    const reference = await freshBoardSize(browser, viewport);
    check(Math.abs(s.board.width - reference.width) <= 1, `game open ${viewport.width}x${viewport.height}: board equals a fresh load`);
  }
  check((await game.evaluate(() => AppState.game.fen())) !== startFen, 'moves were really played on the board while resizing');
  console.log('  resize while a real game page is open and moves are played: ok');

  // ---------------------------------------------------------------- 6. right panel opening/closing/content changes in pop-up sizes
  for (const viewport of [{ width: 700, height: 300 }, { width: 600, height: 240 }, { width: 380, height: 640 }, { width: 560, height: 800 }]) {
    const label = `panel ${viewport.width}x${viewport.height}`;
    await game.setViewportSize(viewport); await settle(game);
    const baseline = await snapshot(game);
    for (const tab of ['game', 'position', 'strategy', 'explorer']) {
      const tabButton = game.locator(`.panel-tab[data-tab="${tab}"]`);
      if (await tabButton.count()) await tabButton.evaluate((e) => e.click());
      await game.evaluate(longPanelContent);
      await settle(game);
      const s = await snapshot(game);
      assertLayout(s, `${label} tab ${tab}`);
      check(Math.abs(s.board.width - baseline.board.width) <= 1, `${label}: opening the ${tab} panel does not resize the board`);
    }
    // sidebar (side drawer) open / close
    await game.locator('#mobileGameOptions').click();
    await game.waitForTimeout(250);
    await game.locator('#sidebarBackdrop').click({ force: true });
    await game.waitForFunction(() => document.querySelector('#appSidebar').getBoundingClientRect().right <= 0);
    await settle(game);
    const afterDrawer = await snapshot(game);
    assertLayout(afterDrawer, `${label} after drawer closes`);
    check(Math.abs(afterDrawer.board.width - baseline.board.width) <= 1, `${label}: board back to ${Math.round(baseline.board.width)}px after drawer`);
    // leaving and re-entering the game screen
    await game.evaluate(() => returnToLobby());
    await settle(game);
    await game.evaluate(() => enterWorkspaceFromLobby('play'));
    await settle(game);
    const reopened = await snapshot(game);
    assertLayout(reopened, `${label} game reopened`);
    check(Math.abs(reopened.board.width - baseline.board.width) <= 1, `${label}: reopening the game restores ${Math.round(baseline.board.width)}px (got ${Math.round(reopened.board.width)}px)`);
  }
  console.log('  right panel tabs, side drawer and game close/open in pop-up sizes: ok');

  // ---------------------------------------------------------------- 7. lobby is untouched
  await game.evaluate(() => returnToLobby());
  await settle(game).catch(() => {});
  check(await game.evaluate(() => !document.body.classList.contains('compact-workspace')
    && !document.body.classList.contains('compact-portrait-workspace')
    && !document.body.classList.contains('compact-short-workspace')), 'leaving the game clears compact layout classes');
  check(await game.locator('html').evaluate((e) => getComputedStyle(e).overflowY) !== 'hidden', 'non-game views remain vertically scrollable');
  check(await game.evaluate(() => !document.querySelector('#boardStage, .board-stage-row').style.getPropertyValue('--responsive-board-size')), 'leaving the game clears the stored board size');

  // ---------------------------------------------------------------- 8. Android status/navigation insets in lobby and both mobile game layouts
  await game.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-top', '24px');
    document.documentElement.style.setProperty('--safe-area-inset-bottom', '24px');
    document.documentElement.style.setProperty('--safe-area-inset-left', '12px');
    document.documentElement.style.setProperty('--safe-area-inset-right', '18px');
  });
  const lobbyInsets = await game.evaluate(() => {
    const lobby = document.querySelector('#lobbyScreen');
    const nav = document.querySelector('.lobby-bottom-nav');
    const navItem = nav.querySelector('.bottom-nav-item');
    return {
      topPadding: Number.parseFloat(getComputedStyle(lobby).paddingTop),
      navBottom: nav.getBoundingClientRect().bottom,
      navItemBottom: navItem.getBoundingClientRect().bottom,
      viewportHeight: document.documentElement.clientHeight,
      navBottomPadding: Number.parseFloat(getComputedStyle(nav).paddingBottom),
      navItemLeft: navItem.getBoundingClientRect().left,
      navLastItemRight: nav.lastElementChild.getBoundingClientRect().right,
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  check(lobbyInsets.topPadding >= 24, `lobby content clears the status-bar inset (${lobbyInsets.topPadding}px)`);
  check(Math.abs(lobbyInsets.navBottom - lobbyInsets.viewportHeight) <= 1, 'lobby navigation stays anchored to the bottom edge');
  check(lobbyInsets.navBottomPadding >= 24 && lobbyInsets.navItemBottom <= lobbyInsets.viewportHeight - 23,
    `lobby navigation controls clear the gesture/three-button inset (${JSON.stringify(lobbyInsets)})`);
  check(lobbyInsets.navItemLeft >= 12 && lobbyInsets.navLastItemRight <= lobbyInsets.viewportWidth - 18,
    'lobby navigation controls clear horizontal display cutouts');

  for (const viewport of [{ width: 380, height: 600 }, { width: 700, height: 300 }]) {
    await game.setViewportSize(viewport);
    await game.evaluate(() => enterWorkspaceFromLobby('play'));
    await settle(game);
    const insetLayout = await game.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const nav = rect('.mobile-game-nav');
      const board = rect('#chessboardFrame');
      const topbar = rect('.mobile-topbar');
      const brand = rect('.mobile-game-brand');
      return {
        height: document.documentElement.clientHeight,
        topInset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-safe-area-top')),
        bottomInset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-safe-area-bottom')),
        leftInset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-safe-area-left')),
        rightInset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-safe-area-right')),
        navBottom: nav.bottom,
        navButtonBottom: rect('.mobile-game-nav button:not([hidden])').bottom,
        navButtonLeft: rect('.mobile-game-nav button:not([hidden])').left,
        navButtonRight: rect('.mobile-game-nav button:not([hidden])').right,
        boardTop: board.top,
        boardLeft: board.left,
        boardRight: board.right,
        boardBottom: board.bottom,
        navTop: nav.top,
        topbarBottom: topbar.bottom,
        brandTop: brand.top,
        isPortrait: document.body.classList.contains('compact-portrait-workspace'),
      };
    });
    check(insetLayout.boardTop >= 24, `${viewport.width}x${viewport.height}: board clears the status-bar inset`);
    check(insetLayout.navBottom <= insetLayout.height - 23 && insetLayout.navButtonBottom <= insetLayout.height - 23,
      `${viewport.width}x${viewport.height}: game navigation and controls clear the bottom inset (${JSON.stringify(insetLayout)})`);
    check(insetLayout.boardBottom <= insetLayout.navTop + 1,
      `${viewport.width}x${viewport.height}: board does not overlap the inset-aware game navigation`);
    check(insetLayout.boardLeft >= insetLayout.leftInset - 1
      && insetLayout.boardRight <= viewport.width - insetLayout.rightInset + 1,
    `${viewport.width}x${viewport.height}: board stays within horizontal display cutouts`);
    check(insetLayout.navButtonLeft >= insetLayout.leftInset - 1
      && insetLayout.navButtonRight <= viewport.width - insetLayout.rightInset + 1,
    `${viewport.width}x${viewport.height}: game controls stay within horizontal display cutouts`);
    if (insetLayout.isPortrait) {
      check(insetLayout.brandTop >= 24 && insetLayout.boardTop >= insetLayout.topbarBottom - 1,
        'portrait workspace puts the title and board below the status bar and header');
    }
    await game.evaluate(() => returnToLobby());
    await settle(game);
  }

  // Simulate a docked keyboard by resizing the WebView and removing the covered navigation inset.
  await game.setViewportSize({ width: 380, height: 600 });
  await game.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-bottom', '0px');
    enterWorkspaceFromLobby('play');
  });
  await settle(game);
  await game.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'keyboard-resize-input';
    document.querySelector('#panelBody').append(input);
    input.focus();
  });
  await game.setViewportSize({ width: 380, height: 360 });
  await settle(game);
  const keyboardLayout = await snapshot(game);
  check(keyboardLayout.board.visible && keyboardLayout.board.y >= 24 && keyboardLayout.board.bottom <= keyboardLayout.nav.y + 1,
    `keyboard resize keeps the portrait game board visible above controls (${JSON.stringify({ board: keyboardLayout.board, nav: keyboardLayout.nav })})`);
  check(keyboardLayout.nav.bottom <= 360 && keyboardLayout.scroll.x <= 1,
    'keyboard resize keeps bottom controls onscreen without horizontal overflow');
  await game.setViewportSize({ width: 380, height: 600 });
  await settle(game);

  // ---------------------------------------------------------------- 9. JavaScript errors
  for (const [name, p] of [['matrix page', page], ['resize stress page', stress], ['game page', game]]) {
    check(p.errors.length === 0, `${name}: no JavaScript errors (${p.errors.join('; ')})`);
  }
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

if (failures.length) {
  console.log(`\n${failures.length} FAILED of ${checks} checks`);
  const grouped = new Map();
  for (const message of failures) {
    const kind = message.replace(/^[^:]*: /, '').replace(/[\d.]+/g, '#');
    grouped.set(kind, (grouped.get(kind) ?? []).concat(message));
  }
  for (const [, list] of grouped) console.log(`  x ${list[0]}${list.length > 1 ? `   (+${list.length - 1} similar)` : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${checks} responsive layout checks passed.`);
}
