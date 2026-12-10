import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'www');
const server = http.createServer((request, response) => {
  const requestedPath = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const filePath = requestedPath === '/' ? path.join(webRoot, 'index.html') : path.resolve(webRoot, `.${requestedPath}`);
  if (!filePath.startsWith(`${webRoot}${path.sep}`)) {
    response.writeHead(403).end();
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) { response.writeHead(404).end(); return; }
    const type = filePath.endsWith('.js') ? 'text/javascript'
      : filePath.endsWith('.wasm') ? 'application/wasm' : 'text/html';
    response.writeHead(200, { 'content-type': `${type}; charset=utf-8` }).end(content);
  });
});

const failures = [];
let checks = 0;
const check = (condition, message) => {
  checks += 1;
  if (condition) return;
  failures.push(message);
  throw new Error(message);
};

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 700, height: 900 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !/Failed to load resource|net::ERR/i.test(message.text())) {
      pageErrors.push(message.text());
    }
  });
  await page.route('https://**/*', route => route.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#boardGrid .sq').length === 64);
  await page.evaluate(() => enterWorkspaceFromLobby('play'));
  await page.waitForTimeout(500);

  const panel = page.locator('#panelBody');
  const panelMarkup = `<div style="height:1000px">Long scroll content</div>
    <div class="game-studio-list" style="height:160px;overflow-y:auto">
      ${Array.from({ length: 60 }, (_, i) => `<button class="game-studio-move">Move ${i + 1}</button>`).join('')}
    </div>`;
  const measurePanel = () => panel.evaluate(element => ({
    top: element.scrollTop,
    height: element.scrollHeight,
    client: element.clientHeight,
    max: element.scrollHeight - element.clientHeight,
  }));
  const injectLongContent = () => panel.evaluate(element => {
    element.innerHTML = '<div style="height:800px">Long scroll regression fixture</div>';
    element.style.scrollBehavior = 'auto';
    element.style.overflowAnchor = 'none';
    element.scrollTop = 0;
  });
  for (const [tabIndex, tab] of ['explorer', 'strategy', 'game', 'position', 'database', 'trainer', 'settings'].entries()) {
    if (tabIndex > 0) await panel.evaluate(element => { element.scrollTop = 90; });
    await page.evaluate(activeTab => {
      AppState.analysis.active = false;
      AppState.activeView = activeTab === 'settings' ? 'settings' : 'explorer';
      AppState.activeTab = activeTab === 'settings' ? 'database' : activeTab;
      syncTabButtons();
      renderRightPanel();
    }, tab);
    if (tabIndex > 0) {
      check((await measurePanel()).top === 0, `${tab}: switching panel resets to top`);
    }
    await injectLongContent();
    const initial = await measurePanel();
    check(initial.max > 0, `${tab}: scroll container has range (${initial.height}/${initial.client})`);
    const bottom = await panel.evaluate(element => {
      element.scrollTop = element.scrollHeight;
      return {
        top: element.scrollTop,
        height: element.scrollHeight,
        client: element.clientHeight,
      };
    });
    const bottomMax = bottom.height - bottom.client;
    check(bottom.top >= bottomMax - 1, `${tab}: reaches bottom (${bottom.top}/${bottomMax})`);
    const top = await panel.evaluate(element => {
      element.scrollTop = 0;
      return element.scrollTop;
    });
    check(top <= 1, `${tab}: returns to top (${top})`);
    const rapid = await panel.evaluate(element => {
      const max = element.scrollHeight - element.clientHeight;
      element.scrollTop = max * 0.75;
      const down = element.scrollTop;
      element.scrollTop = max * 0.25;
      const up = element.scrollTop;
      return { down, up };
    });
    check(rapid.down > 0 && rapid.up < rapid.down,
      `${tab}: rapid up/down retains direction (${rapid.down} -> ${rapid.up})`);
    console.log(`  ${tab}: scrollTop 0 -> ${bottom.top}/${bottomMax} -> ${top} (clientHeight ${initial.client})`);
  }

  const assertRerenderKeepsScroll = async (label, renderer) => {
    await page.evaluate(({ name, markup }) => {
      window[name] = () => markup;
      renderRightPanel();
      const body = document.getElementById('panelBody');
      body.scrollTop = 180;
      body.querySelector('.game-studio-list').scrollTop = 55;
    }, { name: renderer, markup: panelMarkup });
    await page.evaluate(() => renderRightPanel());
    const position = await panel.evaluate(element => ({
      panel: element.scrollTop,
      nested: element.querySelector('.game-studio-list')?.scrollTop ?? -1,
    }));
    check(position.panel === 180 && position.nested === 55,
      `${label}: rerender preserves parent/nested scroll (${position.panel}/${position.nested})`);
  };
  const assertToolbarKeepsPageAtTop = async label => {
    await page.waitForTimeout(500);
    const scroll = await page.evaluate(() => ({
      html: document.documentElement.scrollTop,
      body: document.body.scrollTop,
    }));
    check(scroll.html <= 1 && scroll.body <= 1,
      `${label}: toolbar action does not move page scroll (${scroll.html}/${scroll.body})`);
  };

  await page.evaluate(() => {
    AppState.mode = 'play';
    AppState.activeView = 'explorer';
    AppState.activeTab = 'explorer';
    syncTabButtons();
    window.renderFreePlayPanelHtml = () => '';
  });
  await assertRerenderKeepsScroll('free-play panel', 'renderFreePlayPanelHtml');

  const playMove = async (from, to) => {
    await page.evaluate(() => { AppState.selectedSq = -1; });
    const box = await page.locator('#chessboardFrame').boundingBox();
    const point = name => ({
      x: box.x + ((name.charCodeAt(0) - 97) + 0.5) * (box.width / 8),
      y: box.y + (8 - Number(name[1]) + 0.5) * (box.height / 8),
    });
    for (const square of [from, to]) {
      const { x, y } = point(square);
      await page.mouse.click(x, y);
    }
  };
  await playMove('e2', 'e4');
  check((await measurePanel()).top === 180, 'chess move rerender retains panel scroll position');

  await page.evaluate(() => {
    window.requestStockfishAnalysis = () => {};
    window.renderStrategyTabHtml = () => '';
  });
  await page.locator('#mobileGameAnalyze').click();
  await assertToolbarKeepsPageAtTop('Analysis Mode');
  await assertRerenderKeepsScroll('Analysis Mode', 'renderStrategyTabHtml');

  await page.evaluate(() => { window.renderGameStudioTabHtml = () => ''; });
  await page.locator('#mobileGameReplay').click();
  await assertToolbarKeepsPageAtTop('Replay');
  await page.evaluate(() => enterFreeReplay());
  await assertRerenderKeepsScroll('Free Replay', 'renderGameStudioTabHtml');

  await page.evaluate(() => {
    exitFreeReplay();
    window.renderPositionEditorTabHtml = () => '';
  });
  await page.locator('#mobileGameEditor').click();
  await assertToolbarKeepsPageAtTop('Position Editor');
  await assertRerenderKeepsScroll('Position Editor', 'renderPositionEditorTabHtml');

  await page.evaluate(() => {
    document.getElementById('panelBody').scrollTop = 180;
    returnToLobby();
    document.documentElement.style.setProperty('--safe-area-inset-top', '24px');
    document.documentElement.style.setProperty('--safe-area-inset-bottom', '24px');
    enterWorkspaceFromLobby('play');
    window.__freshWorkspacePanelScroll = document.getElementById('panelBody').scrollTop;
    const body = document.getElementById('panelBody');
    body.innerHTML = '<div style="height:1800px">Safe-area scroll fixture</div>';
    body.style.scrollBehavior = 'auto';
    body.style.overflowAnchor = 'none';
    body.scrollTop = 240;
    window.dispatchEvent(new Event('resize'));
  });
  check(await page.evaluate(() => window.__freshWorkspacePanelScroll === 0),
    'new game session starts at the top after returning from a prior session');
  await page.waitForTimeout(500);
  const inset = await page.evaluate(() => ({
    top: document.getElementById('panelBody').scrollTop,
    navBottom: document.querySelector('.mobile-game-nav').getBoundingClientRect().bottom,
    viewport: document.documentElement.clientHeight,
    bottomInset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-safe-area-bottom')),
  }));
  check(inset.top >= 240, `safe-area resize retains panel scroll (${inset.top})`);
  check(inset.navBottom <= inset.viewport - inset.bottomInset + 1,
    `toolbar clears navigation inset (${inset.navBottom}/${inset.viewport} - ${inset.bottomInset})`);

  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'scroll-keyboard-input';
    document.getElementById('panelBody').append(input);
    input.focus();
  });
  await page.setViewportSize({ width: 380, height: 360 });
  await page.waitForTimeout(500);
  const keyboardShown = await measurePanel();
  check(keyboardShown.top > 0 && keyboardShown.max > 0,
    `keyboard-show resize keeps panel scroll reachable (${keyboardShown.top}/${keyboardShown.max})`);
  await page.setViewportSize({ width: 380, height: 600 });
  await page.waitForTimeout(500);
  const keyboardHidden = await measurePanel();
  check(keyboardHidden.top > 0 && keyboardHidden.max > 0,
    `keyboard-hide resize keeps panel scroll reachable (${keyboardHidden.top}/${keyboardHidden.max})`);
  await page.evaluate(() => {
    document.activeElement.blur();
    document.getElementById('scroll-keyboard-input')?.remove();
  });

  await page.setViewportSize({ width: 600, height: 380 });
  await page.waitForTimeout(500);
  const landscape = await measurePanel();
  check(landscape.top > 0 && landscape.max > 0,
    `landscape rotation keeps panel scroll reachable (${landscape.top}/${landscape.max})`);
  await page.setViewportSize({ width: 380, height: 600 });
  await page.waitForTimeout(500);
  const portrait = await measurePanel();
  check(portrait.top > 0 && portrait.max > 0,
    `portrait rotation keeps panel scroll reachable (${portrait.top}/${portrait.max})`);

  check(pageErrors.length === 0, `no browser errors (${pageErrors.join('; ')})`);
  console.log(`All ${checks} scroll regression checks passed.`);
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}

if (failures.length) process.exitCode = 1;
