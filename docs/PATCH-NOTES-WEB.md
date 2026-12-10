# Mobile Controls Patch

## Added

- Always-visible **Flip** action in the mobile in-game bottom bar. It rotates only the board orientation and does not change the human/bot colors.
- Bot-game-only **Switch** action in the mobile bottom bar, plus the desktop toolbar. It changes which color the human controls while preserving the current board position.
- Bot search result validation after a side switch, so Stockfish cannot apply a move on the human's turn or apply a move for an outdated position.

## Validation

- Inline JavaScript syntax: passed with `node --check`.
- HTML structural checks: passed; all 105 element IDs are unique and the new controls and handlers are present.
- ZIP integrity: checked after packaging.

Physical Android testing is still required to confirm touch behavior and performance on the target phone.

## Pop-up / floating-window board sizing fix

- `installResponsiveViewportHandling()` now re-measures the board from a layout with no stored size on every update (no cached `last*` values), so a size from an earlier pop-up size can never limit the next one.
- It evaluates the landscape and portrait layouts and uses the one that gives the larger board (fixes 78px boards at 360x300 and boards taller than the window at 480-980px wide portrait pop-ups).
- Resize/orientation/visualViewport events update synchronously, then again after a short delay; a timer backs up `requestAnimationFrame` (paused in unfocused pop-ups).
- Landscape right panel now fills spare width (up to 420px) instead of leaving a dead strip; board is height-limited there.
- Desktop: `.board-column` may shrink so the 340px panel is no longer pushed outside windows 981-1180px wide; the eval bar width is subtracted from board width.
- `scripts/test-responsive-layout.mjs` rewritten (2860 checks: pop-up sizes, many resizes, rotations, live game, independent panel-list scrolling, panel/drawer, JS errors). `INDEX_FILE=... REPORT_ONLY=1` compares builds.
