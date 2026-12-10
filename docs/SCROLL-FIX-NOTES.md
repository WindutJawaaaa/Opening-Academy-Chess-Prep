# Scroll fix notes

Symptom: the right panel (Database / Strategy / Game ...) could not be scrolled to its end and
seemed to "jump back"; the previous `scrollTop` restore in `renderRightPanel()` only hid symptoms.

Root causes found (each has a regression test in `scripts/test-scroll-behavior.mjs`):

1. **Layout probing (main cause).** `installResponsiveViewportHandling()` compared the landscape
   and portrait layouts by switching the classes on the live DOM and forcing a layout. After that
   Chromium kept stale scroll bounds for `#panelBody`: native touch/wheel scrolling stopped about
   580 px (27 % on a 390x844 phone) before the real end, while `scrollTop = x` from script still
   worked, so earlier tests passed. Now the mode is chosen by arithmetic (`estimateBoard`) and the
   DOM is only switched to the winner. `scripts/test-responsive-layout.mjs` compares the estimate
   with the real layouts so it cannot drift silently.
2. **Render loop when the engine fails.** A failed analysis re-rendered the Strategy panel, which
   asked for the same analysis again, forever (page froze). `analysis.errorFen` stops the retry;
   the refresh button clears it.
3. **Panel rebuilt under the finger.** Engine results / state changes replaced `#panelBody`
   innerHTML during a touch gesture. Identical markup is now skipped, and renders requested while
   the finger is down are queued and run once after `touchend`.
4. **Smooth-scroll library.** Lenis (loaded from a CDN, not testable offline) is stopped while the
   game screen is open and `data-lenis-prevent` marks the panel and sidebar.

Verified in headless Chromium (touch via CDP, real Stockfish worker). NOT verified on a physical
Android device or the real Android System WebView, and Lenis/GSAP were stubbed offline.

## Follow-up: board/panel not responding in pop-up mode

Found with `scripts/test-board-input.mjs` (fails on the previous build, passes now):

- The touch guard added for scrolling could stay locked forever when a touch never ended (pop-up
  moved/resized/unfocused mid-touch). The right panel then stopped updating and its buttons went
  stale. The guard now releases on `touchcancel`, `pointercancel`, `blur`, `resize`, `visibilitychange`
  and after 1.2 s without touch activity.
- A touch cancelled by the system during a piece drag left the drag state and the ghost piece
  behind. The board now resets its gesture on `pointercancel` / `blur`.
- Checked and found fine: nothing covers the board at any window size from 300x200 to 1300x900
  (468 sizes), taps, drags and resizing between taps all play moves.

Not reproduced: a real Samsung Pop-up View on a physical phone.

## Bot search watchdog

If the engine never answers a bot move (throttled pop-up, lost worker message) the human was locked
out for up to 60 s. `armBotWatchdog()` sets ONE timer per search (45 s). On timeout it frees
`bot.thinking`, aborts the stuck worker (`StockfishWasm.abortSearch()`), keeps the mode as "bot",
hands the stuck turn to the human and shows a toast. A late answer is ignored by the generation
check. The timer is cleared when the search ends and by `invalidateBotTurn()`.
