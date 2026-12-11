# Chess Opening Academy — Android (Capacitor)

This is the Android packaging project for the existing Chess Opening Academy web app. It keeps the current chess UI and game logic, while bundling Stockfish 19 Full (single-threaded WASM) locally, with Stockfish 19 Lite as a startup fallback.

## What is included

```text
.
├── www/                         # Static web app source
│   ├── index.html
│   └── engine/
│       ├── stockfish-19-single.js             # Full engine (primary)
│       ├── stockfish-19-single.wasm
│       ├── stockfish-19-lite-single.js        # Lite fallback
│       └── stockfish-19-lite-single.wasm
├── dist/                        # Generated web build (not committed)
├── capacitor.config.json
├── package.json
├── scripts/verify-project.mjs
├── scripts/build-web.mjs
└── .github/workflows/android-debug.yml
```

- Stockfish JS and WASM are packaged in `www/engine/`; the app does not download the chess engine from a CDN.
- Stockfish 19 Full single-threaded is used first for stronger analysis and play. If it cannot initialize, the app starts the local Lite engine as a fallback. Both builds are offline-capable; the Full WASM file is about 95 MB and takes more storage and initial loading time.
- Bot searches use bounded thinking-time budgets (about 0.75–2.2 seconds by strength setting) and the move picker checks repetitions, likely PV loops, immediate draws, and 50-move clock resets before choosing among near-equal moves.
- The engine is started in a Web Worker and communicates through UCI.
- Capacitor serves the bundled app from its local HTTPS origin, so the worker and its sibling WASM file remain on the same origin.
- The web app and local engine can run without internet. The online Lichess opening database and optional remote animation libraries still need internet.
- The mobile Flip/Switch controls from the web build are retained.

## Play, analysis, and review

- Solo Play and Two Players allow legal moves for both sides; Play vs Bot and Computer vs Computer use the locally bundled Stockfish engine.
- Analysis is opt-in and provides up to three visual-only recommendations, relative move-quality percentages, evaluations, depth, nodes, NPS, and principal variations.
- Game Studio supports move navigation and replay. Free Replay edits a separate game copy, so the original game can be restored without triggering bot replies.
- Game Review analyzes recorded moves with Stockfish evaluations and reports per-move classifications and accuracy estimates.
- The game workspace adapts to the available WebView size, with a compact board-and-analysis layout for wide floating windows and a contained stacked layout for narrow portrait windows. Android activity resizing is enabled.
- Capacitor 8's built-in `SystemBars` handles Android `WindowInsets`; CSS consumes its injected safe-area values once, with `env(safe-area-inset-*)` as the browser fallback. Status and navigation bars stay visible with light icons on the dark app background.

## Build an APK with GitHub Actions (works from a phone)

1. Push the project contents, including `.github/workflows`, to the `main` branch.
2. Open the repository's **Actions** tab.
3. Select **Build Android APK**, then choose **Run workflow**. A push to `main` also starts a build automatically.
4. When the workflow finishes, open that run and download the artifact named **Chess-Opening-Academy-debug-apk**.
5. Inside the artifact ZIP is `app-debug.apk`, which can be installed on the Android device.

The workflow installs Node.js 24, Java 21, and Android SDK API 36; installs the pinned Capacitor 8 packages from the lockfile; validates the static app and Stockfish UCI engine; builds `dist/` from `www/`; generates the native Android project; syncs the local HTML and engine; and assembles the debug APK.

## Build locally with Android Studio

Requirements: Node.js 24+, Android Studio, JDK 21, and Android SDK Platform 36. Use JDK 21 for the Android Gradle build, matching the GitHub Actions workflow.

```bash
npm ci
npm run verify
npm run build
npm run android:add       # run only the first time
npm run android:sync
npx cap open android
```

Or build a debug APK from the terminal after the Android project has been generated:

```bash
npm run android:debug
```

## Responsive WebView regression test

Install the Playwright Chromium runtime, then run the DOM-measured layout and touch-scroll checks:

```bash
npx playwright install chromium
npm run test:responsive
```

The test covers portrait, landscape, resized windows, board bounds, panel scrolling, tab changes, focused input sizing, and simulated top/bottom Android insets.

APK output:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

## Testing note

The complete configured suite passed during this maintenance: `npm run verify`, `npm run test:engine`, `npm run test:engine-logic`, `npm run test:responsive`, `npm run test:scroll`, `npm run test:scroll-behavior`, `npm run test:board-input`, `npm run test:bot-selection`, and `npm run test:engine-queue`. `npm run build`, `npm run android:add`, and `npm run android:sync` also passed. The local APK build could not run on the available host because it has Java 25 and no Android SDK configured; the repository's GitHub Actions Android build passed for the preceding `main` commit using JDK 21 and Android SDK 36. These browser tests do not replace physical-device checks of Android System WebView behavior and first-time Full-engine initialization.

## Stockfish license

Both supplied Stockfish 19 JS builds identify themselves as GPLv3. The full GPL-3.0 license text is included at `LICENSES/GPL-3.0.txt`; the engine's original source notices remain in their JS files. Keep those notices intact and comply with the applicable GPL terms when redistributing the engine or a combined application.
