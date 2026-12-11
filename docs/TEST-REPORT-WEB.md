# Test Report — Chess Opening Academy / Stockfish 19 Full + Lite fallback

## Passed

- Inline application JavaScript syntax check (`node --check`).
- Supplied `stockfish-19-lite-single.js` and its matching `.wasm` loaded in a WorkerGlobalScope-compatible harness using the default sibling-WASM URL (no URL override).
- UCI handshake: `uci` → `uciok`; `isready` → `readyok`.
- Stockfish returned a legal start-position best move (`e2e4`).
- MultiPV returned three candidate lines.
- UCI `searchmoves d2d4` returned `bestmove d2d4`.
- Chromium UI smoke test at 390 × 844: lobby rendered, 64 board squares appeared, and no page-level JavaScript errors occurred.
- UI workflow smoke tests with a simulated Worker: bot played as Black after a White move; bot played as White; bot target setting stayed fixed after the setup slider was changed; a completed four-ply Fool's Mate triggered the move-by-move review; review remained visible after navigating to an earlier ply.
- Chess rule engine checks from the audit: initial-position perft depths 1–4 = 20, 400, 8,902, 197,281; Kiwipete depths 1–3 = 48, 2,039, 97,862; castling, en passant, legal promotion, Fool's Mate, and the 114 embedded opening lines were checked.

## Not verified in this environment

- The actual WASM worker running inside a real Chrome page. The available Chromium sandbox blocked navigation to the local HTTP server (`ERR_BLOCKED_BY_ADMINISTRATOR`). Actual engine/UCI execution was therefore tested in the WorkerGlobalScope-compatible harness, while the browser UI workflow used a simulated Worker.
- Physical Android Chrome performance, memory use, and device-specific behavior.
- A complete real-engine game followed by full-depth review in the browser.
- Online Lichess opening-database synchronization and availability of every Blackmar-Diemer sub-variation.

## Review metric note

Accuracy percentages are estimates derived from Stockfish centipawn loss. They are not an official universal accuracy metric and are not guaranteed to equal the selected bot target. Review classifications use these project thresholds: 50 cp (Inaccuracy), 100 cp (Mistake), and 200 cp (Blunder).

## Engine file hashes

- `engine/stockfish-19-lite-single.js` — SHA-256 `ccb130d7ff29408531c47d859a49f91d59d4f482d05a53eb1a3231a4f624c91a`
- `engine/stockfish-19-lite-single.wasm` — SHA-256 `ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de`


## Mobile controls update (December 8, 2026)

### Passed for this update

- Updated inline application JavaScript syntax check (`node --check`).
- Static DOM checks: unique IDs for the added controls; mobile Flip and Switch buttons exist; desktop Switch button exists.
- Static wiring checks: mobile and desktop Flip handlers toggle only board orientation; Switch Sides updates the human side, board orientation, and bot turn scheduling.
- Asynchronous bot guard: if the player switches sides while Stockfish is searching, the result is discarded when it would move for the human or when the position has changed.
- ZIP structure check: HTML, README, test report, and both matching local Stockfish engine files are included.

### Not verified for this update

- Interactive behavior on the user's physical Android phone. This build has not yet been installed and tested on the Samsung device.
- A full live Stockfish bot game while repeatedly switching sides on Android.

## Android packaging verification (December 7, 2026)

### Passed

- Clean npm install with Capacitor 8.6.3; `npm audit` reported zero vulnerabilities.
- Project structure checks, inline JavaScript syntax, and the bundled Stockfish UCI handshake/search.
- Static web build and Capacitor Android asset sync.
- Debug APK build with Android SDK Platform 36 and Java 21.
- APK metadata reports application ID `com.chessopeningacademy.app`, target SDK 36, and includes the app HTML plus the matching local Stockfish JS and WASM files.

### Not verified

- Installing or launching the APK on a physical Android device.
- Running the full app and Stockfish Worker inside an Android WebView.

## Android safe-area fix (December 9, 2026)

### Passed

- `npm run verify`, `npm run test:engine`, and the responsive Chromium suite (2,877 checks).
- Safe-area regression cases with simulated 24 px top/bottom insets and horizontal display cutouts in portrait and landscape layouts.
- A keyboard-resize simulation, board bounds, navigation control reachability, and orientation changes without stale board sizing.
- Capacitor Android asset sync and Android SDK 36 debug APK build; APK metadata confirms app ID `com.chessopeningacademy.app` and target SDK 36.

### Not verified

- Installation and visual inspection on a physical Android device or emulator. The browser regression simulates insets and keyboard-driven WebView resize; it does not replace testing actual gesture and three-button navigation modes on hardware.


## Stockfish 19 Full / bot and analysis update (December 11, 2026)

### Passed in this update

- Project integrity checks (`npm run verify`).
- Static web build (`npm run build`), including the Full JS/WASM and Lite fallback JS/WASM files.
- Inline application JavaScript syntax check (`node --check`).
- Direct UCI tests for both Stockfish 19 Full single-threaded and Stockfish 19 Lite: UCI handshake, MultiPV evaluation, time-boxed search, and constrained `searchmoves`.
- Full Stockfish is now the primary local engine; Lite starts only if Full fails to initialize.
- Bot searches are capped by per-strength move-time budgets; analysis searches also use a bounded time budget.
- `npm run test:engine-logic`: all 11 browser-independent tests passed, covering immediate threefold, second repetition, PV loops, 50-move-clock resets, forced-draw acceptance, CVC move choice, unchanged live history, and bounded search tiers.
- Repetition/loop filtering now examines the engine principal variation on a copied game state, and avoids predicted repetitions or draws when a reasonably close alternative exists.

### Not verified in this update

- Playwright browser suites (`test:engine-queue`, `test:bot-selection`, responsive and UI suites) could not be run because the Playwright package was not available in this workspace.
- Android Gradle rebuild, WebView execution, and physical-device tests were not performed in this pass.
- Stockfish 19 Full's WASM is about 95 MB. Its loading time and memory use must still be checked on the target Android device; the app retains Lite as a fallback if Full cannot initialize.

### Engine selection and time budgets

- Primary: `stockfish-19-single.js` + `stockfish-19-single.wasm` (Full, single-threaded).
- Fallback: `stockfish-19-lite-single.js` + `stockfish-19-lite-single.wasm`.
- Bot target tiers: 10–18 search plies with 750–2,200 ms UCI move-time limits, depending on target strength.
- Draw avoidance is a preference, not an outcome guarantee: the engine must still accept a draw when the position is forced or avoiding it would lose substantially more material.


### Engine file hashes (December 11, 2026)

- `engine/stockfish-19-single.js` — SHA-256 `e0e7d840d43fdd3070ff90390573dc75f89ff36798ac94b9daf1e5a83343fd08`
- `engine/stockfish-19-single.wasm` — SHA-256 `991bede2f253ebb08ff01fcc48270f4b9c8e66b12d5bd5f8d6f52eb3e3b3a740`
- `engine/stockfish-19-lite-single.js` — SHA-256 `ccb130d7ff29408531c47d859a49f91d59d4f482d05a53eb1a3231a4f624c91a`
- `engine/stockfish-19-lite-single.wasm` — SHA-256 `ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de`
