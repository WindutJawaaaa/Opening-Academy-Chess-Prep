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

## Follow-up: uneven board squares and bot draws

### Board squares of different size / last rank cut off (pop-up)
- Cause: `.board-grid` used `repeat(8, 1fr)`. `1fr` means `minmax(auto, 1fr)`, so a row could never be smaller than its
  content. In a small pop-up the rows holding pieces stayed tall while the empty rows were squeezed to ~0-20px (or the
  grid grew past the board and the bottom rank was clipped by the board frame).
- Fix: `repeat(8, minmax(0, 1fr))` for columns and rows, plus `min-width/min-height: 0` on `.sq`.
- Regression: `test:responsive` now checks in every viewport and resize step that all 64 squares exist, are equal and exactly
  1/8 of the board, and that the last rank/file is inside the board (3,689 checks; 108 fail on the previous build).

### Bot repeating the same moves -> draw
- Cause: `chooseMove` picked the candidate closest to the target accuracy and only added a 0.2 random tie-break, with no
  knowledge of the game. Same position -> same move, so the bot king/queen shuffled until threefold repetition or the 50-move
  rule. In won positions every move is ~100% accurate, so the choice was close to random and made no progress.
- Fix (`selectBotMove`, `selectStrongMove`): the bot looks ahead on a copy of the game; unless it is clearly losing
  (<= -150 cp) it avoids moves that end the game as a draw (if an alternative with >= 35% accuracy exists), penalises moves that
  make a position occur for the 2nd time, prefers pawn moves/captures when the 50-move clock is high, ranks near-ties by
  engine rank, and plays its strongest moves when winning with a stale clock. Computer-vs-computer uses the same look-ahead.
- Tests: `test:bot-selection` (21 checks): scripted candidates on a real game (old rule picked the draw move 300/300 times, new
  0/300), losing bot may still draw, blunder is not preferred to a draw, 50-move case, and three real Stockfish K+Q vs K games
  against a shuffling king. Before the fix 2 of 3 such games ended as a draw; after it 8 of 8 (and the 3 in the test) end in mate.

All results above come from headless Chromium simulation, not a physical Android device.
