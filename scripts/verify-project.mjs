import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'package.json',
  'capacitor.config.json',
  'www/index.html',
  'www/engine/stockfish-19-single.js',
  'www/engine/stockfish-19-single.wasm',
  'www/engine/stockfish-19-lite-single.js',
  'www/engine/stockfish-19-lite-single.wasm',
  '.github/workflows/android-debug.yml',
];
const missing = required.filter((file) => !fs.existsSync(path.join(root, file)));
if (missing.length) {
  console.error('Missing required project files:', missing.join(', '));
  process.exit(1);
}

const html = fs.readFileSync(path.join(root, 'www/index.html'), 'utf8');
const config = JSON.parse(fs.readFileSync(path.join(root, 'capacitor.config.json'), 'utf8'));
const manifestPath = path.join(root, 'android/app/src/main/AndroidManifest.xml');
const manifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
const engineJsPath = path.join(root, 'www/engine/stockfish-19-single.js');
const engineWasmPath = path.join(root, 'www/engine/stockfish-19-single.wasm');
const liteEngineJsPath = path.join(root, 'www/engine/stockfish-19-lite-single.js');
const liteEngineWasmPath = path.join(root, 'www/engine/stockfish-19-lite-single.wasm');
const editorOpen = html.slice(
  html.indexOf('function openPositionEditor()'),
  html.indexOf('function cancelPositionEditor()'),
);
const editorCancel = html.slice(
  html.indexOf('function cancelPositionEditor()'),
  html.indexOf('function positionEditorValidation('),
);
const editorApply = html.slice(
  html.indexOf('function applyPositionEditor('),
  html.indexOf('function handlePositionEditorSquare('),
);
const gameAnalyzeAction = html.slice(
  html.indexOf('bind("btnGameAnalyzePosition"'),
  html.indexOf('bind("btnGameEditPosition"'),
);
const botScheduler = html.slice(
  html.indexOf('function queueBotReply()'),
  html.indexOf('function matchBoardToOpening()'),
);
const responsiveHandler = html.slice(
  html.indexOf('function installResponsiveViewportHandling()'),
  html.indexOf('function initApp()'),
);

const checks = [
  ['Capacitor webDir points to the web build output', config.webDir === 'dist'],
  ['Capacitor app name is configured', config.appName === 'Chess Opening Academy'],
  ['Android app ID is valid', /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(config.appId)],
  ['Capacitor SystemBars keeps both bars visible and passes CSS insets', config.plugins?.SystemBars?.hidden === false && config.plugins.SystemBars.style === 'DARK' && config.plugins.SystemBars.insetsHandling === 'css' && config.plugins.SystemBars.initialViewportFitValueHint === 'cover'],
  ['Full Stockfish worker is local with a Lite fallback', html.includes('./engine/stockfish-19-single.js') && html.includes('./engine/stockfish-19-lite-single.js')],
  ['HTML creates a Web Worker', /new\s+Worker\s*\(/.test(html)],
  ['Full and Lite Stockfish JS/WASM pairs are bundled', fs.statSync(engineJsPath).size > 1000 && fs.statSync(engineWasmPath).size > 50000000 && fs.statSync(liteEngineJsPath).size > 1000 && fs.statSync(liteEngineWasmPath).size > 100000],
  ['App shell uses a user-zoomable device WebView viewport', /<meta[^>]+name="viewport"[^>]+width=device-width[^>]+initial-scale=1(?:\.0)?/i.test(html) && !/maximum-scale\s*=\s*1|user-scalable\s*=\s*no/i.test(html)],
  ['Viewport enables edge-to-edge safe-area reporting', /<meta[^>]+name="viewport"[^>]+viewport-fit=cover/i.test(html) && html.includes('--safe-area-inset-top, env(safe-area-inset-top, 0px)') && html.includes('--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)')],
  ['Responsive workspace follows WebView resize events', /function installResponsiveViewportHandling\(\)/.test(html) && /new ResizeObserver\(/.test(html)],
  ['Responsive sizing uses the WebView layout viewport dimensions', /const width = root\.clientWidth \|\| window\.innerWidth;/.test(responsiveHandler) && /const height = root\.clientHeight \|\| window\.innerHeight;/.test(responsiveHandler) && !/screen\.width|devicePixelRatio/.test(responsiveHandler)],
  ['Board size is re-measured from scratch on every update (no stored size), idempotent, and sync + timer fallbacks exist', responsiveHandler.includes('chooseMode(width, height)') && !/for \(const mode of candidates\)/.test(responsiveHandler) && !/lastBoardSize|lastAvailableWidth/.test(responsiveHandler) && responsiveHandler.includes('const size = measureBoard(mode, width)') && /function setVar|const setVar/.test(responsiveHandler) && responsiveHandler.includes('setTimeout(() =>') && responsiveHandler.includes('requestAnimationFrame(')],
  ['Panel content has bounded touch-friendly independent scroll regions', /\.panel-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*touch-action:\s*pan-y;/s.test(html) && /\.game-studio-list\s*\{[^}]*overflow-y:\s*auto;[^}]*touch-action:\s*pan-y;/s.test(html) && /\.review-move-list\s*\{[^}]*overflow-y:\s*auto;[^}]*touch-action:\s*pan-y;/s.test(html)],
  ['Focusable text controls retain 16px minimum text size', /\.search-input,\s*\.select-input,\s*\.textarea-input\s*\{[^}]*font-size:\s*16px;/s.test(html) && /\.analysis-controls select,\s*\.editor-field input,\s*\.editor-field select\s*\{[^}]*font-size:16px;/s.test(html) && !/compact-workspace \.editor-field input,[\s\S]{0,100}?font-size:\s*1[0-5]px/.test(html)],
  ['Wide compact layout keeps the board beside its panel', /body\.workspace-open\.compact-workspace \.main-workspace\s*\{[^}]*grid-template-columns/s.test(html)],
  ['Compact portrait layout keeps the board and panel in view', /body\.workspace-open\.compact-portrait-workspace \.main-workspace\s*\{[^}]*grid-template-rows/s.test(html)],
  ['Desktop workspace hides mobile navigation and fits the board to its stage', /\.mobile-game-nav\s*\{\s*display:\s*none\s*;\s*\}/.test(html) && /@media\s*\(min-width:\s*981px\)/.test(html) && /body\.workspace-open \.board-stage-row\s*\{\s*flex:1 1 0;/s.test(html)],
  ['Position editor provides separate Continue and Analyze actions', /data-editor-apply="continue"/.test(html) && html.includes('Apply &amp; Continue vs Bot') && /data-editor-apply="analyze"[^>]*>Apply &amp; Analyze/.test(html)],
  ['Game Studio analysis stays in its selected tab without disabling the bot', gameAnalyzeAction.includes('AppState.activeTab = "strategy"') && !gameAnalyzeAction.includes('intent') && !gameAnalyzeAction.includes('ed.originalActiveTab')],
  ['Opening editor preserves the bot mode and settings', editorOpen.includes('originalMode:AppState.mode') && editorOpen.includes('originalBot') && editorOpen.includes('invalidateBotTurn()') && !/AppState\.mode\s*=\s*"analysis"|enabled:false/.test(editorOpen)],
  ['Cancel restores the original game and resumes only when appropriate', editorCancel.includes('AppState.game = ed.originalGame') && editorCancel.includes('ed.originalBot') && /AppState\.mode === "bot" \|\| AppState\.mode === "cvc"/.test(editorCancel) && editorCancel.includes('queueBotReply()')],
  ['Continue restores the bot game and schedules the bot turn once', editorApply.includes('ed.originalMode') && editorApply.includes('ed.originalBot.enabled') && (editorApply.match(/queueBotReply\(\)/g) || []).length === 1 && editorApply.includes('intent === "analyze"')],
  ['Bot callbacks are invalidated across editor changes and reject stale searches', botScheduler.includes('AppState.positionEditor.active') && botScheduler.includes('AppState.botGeneration') && (botScheduler.match(/generation !== AppState\.botGeneration/g) || []).length >= 3],
  ['Compact board column tracks measured available bounds and short-window toolbar remains touch-sized', html.includes('grid-template-columns:var(--responsive-board-column-width, minmax(0, 2.55fr)) minmax(var(--responsive-panel-min, clamp(140px, 18vw, 160px)), 420px)') && responsiveHandler.includes('Math.min(availableWidth, stageHeight)') && responsiveHandler.includes('mode === "landscape" && height <= 420') && responsiveHandler.includes('--responsive-board-column-width') && /compact-short-workspace \.mobile-game-nav button\s*\{[^}]*min-height:\s*32px/s.test(html)],
  ['Game panels retain independent touch scrolling and zoom-safe form sizing', /\.panel-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*touch-action:\s*pan-y;/s.test(html) && /\.game-studio-list\s*\{[^}]*overflow-y:\s*auto;[^}]*touch-action:\s*pan-y;/s.test(html) && /\.search-input,\s*\.select-input,\s*\.textarea-input\s*\{[^}]*font-size:\s*16px;/s.test(html) && /new-game-time-control select\s*\{[^}]*font-size:16px;/.test(html)],
];
if (manifest !== null) {
  checks.push(
    ['Android activity supports resizable windows', /<activity\b(?=[^>]*android:resizeableActivity="true")[^>]*>/s.test(manifest)],
    ['Android activity does not force a screen orientation', !/android:screenOrientation\s*=/.test(manifest)],
  );
}
let failed = false;
for (const [label, passed] of checks) {
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}`);
  if (!passed) failed = true;
}
if (failed) process.exit(1);
console.log('\nProject structure checks passed.');
