// Bot move choice: must not walk into draws (threefold, 50-move, repeated positions) when it is not worse.
// Pure selection logic is tested on a real ChessGame with scripted engine candidates, then a real Stockfish game.
// Simulated in headless Chromium; no physical device.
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
let browser;

try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 700, height: 400 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.route('https://**/*', (route) => route.abort());
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof StockfishWasm !== 'undefined' && document.querySelectorAll('#boardGrid .sq').length === 64);

  // ---- 1. Scripted candidates on a real game --------------------------------------------------
  const unit = await page.evaluate(() => {
    const out = {};
    const play = (game, sans) => sans.forEach((san) => { if (!game.move(san)) throw new Error('illegal ' + san); });
    const cand = (from, to, scoreCp, multipv) => ({ from, to, promotion: null, scoreCp, multipv, uci: from + to, san: '', depth: 8 });
    // Old rule, copied from the previous build: closest accuracy to the target, tiny random tie-break.
    const oldPick = (candidates, fen, target) => {
      const mover = fen.split(/\s+/)[1];
      return candidates.map((m) => ({ m, d: Math.abs(TacticalEvaluator.estimateMoveAccuracy(candidates[0].scoreCp, m.scoreCp, mover) - target) + Math.random() * 0.2 }))
        .sort((a, b) => a.d - b.d)[0].m;
    };
    const live = (game) => JSON.stringify({ fen: game.fen(), plies: game.history.length, redo: game.redoStack.length, pos: game.posCounts });

    // A. Black to move; Ng8 would be the 3rd occurrence of the start position (threefold).
    const g1 = new ChessGame();
    play(g1, ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']);
    const fenA = g1.fen();
    const candsA = [cand('f6', 'g8', 0, 1), cand('e7', 'e6', 10, 2), cand('d7', 'd5', 20, 3), cand('a7', 'a6', 30, 4)];
    const before = live(g1);
    let oldRepeats = 0, newRepeats = 0, newDraws = 0;
    for (let i = 0; i < 300; i += 1) {
      if (oldPick(candsA, fenA, 100).uci === 'f6g8') oldRepeats += 1;
      const pick = StockfishWasm.selectBotMove({ candidates: candsA, game: g1, fen: fenA, targetForThisMove: 100 });
      if (pick.move.uci === 'f6g8') newRepeats += 1;
      if (pick.look.drawNow) newDraws += 1;
    }
    out.A = { oldRepeats, newRepeats, newDraws, untouched: live(g1) === before };

    // B. Same position but the bot is clearly losing: taking the draw is fine.
    const candsB = [cand('f6', 'g8', 400, 1), cand('e7', 'e6', 430, 2), cand('d7', 'd5', 450, 3)];
    out.B = StockfishWasm.selectBotMove({ candidates: candsB, game: g1, fen: fenA, targetForThisMove: 100 }).move.uci;

    // C. The only alternatives are blunders: keep the draw rather than lose a queen.
    const candsC = [cand('f6', 'g8', 0, 1), cand('d7', 'd5', 900, 2), cand('e7', 'e5', 950, 3)];
    out.C = StockfishWasm.selectBotMove({ candidates: candsC, game: g1, fen: fenA, targetForThisMove: 100 }).move.uci;

    // D. Second occurrence is avoided when an equal move exists (before it becomes the third).
    const g2 = new ChessGame();
    play(g2, ['Nf3', 'Nf6', 'Ng1', 'Ng8']); // start position seen twice, white to move
    const fenD = g2.fen();
    const candsD = [cand('g1', 'f3', 0, 1), cand('e2', 'e4', -5, 2), cand('d2', 'd4', -5, 3)];
    let dRepeat = 0;
    for (let i = 0; i < 300; i += 1) if (StockfishWasm.selectBotMove({ candidates: candsD, game: g2, fen: fenD, targetForThisMove: 100 }).move.uci === 'g1f3') dRepeat += 1;
    let dOld = 0;
    for (let i = 0; i < 300; i += 1) if (oldPick(candsD, fenD, 100).uci === 'g1f3') dOld += 1;
    out.D = { dRepeat, dOld };

    // E. 50-move rule: move 99 of the clock, the king shuffle would make it 100 -> draw; the pawn push resets it.
    const g3 = new ChessGame('4k3/8/8/8/8/8/4P3/4K3 w - - 99 80');
    const fenE = g3.fen();
    const candsE = [cand('e1', 'd1', 300, 1), cand('e2', 'e4', 290, 2)];
    let eDraw = 0, eOldDraw = 0;
    for (let i = 0; i < 200; i += 1) {
      if (StockfishWasm.selectBotMove({ candidates: candsE, game: g3, fen: fenE, targetForThisMove: 100 }).move.uci === 'e1d1') eDraw += 1;
      if (oldPick(candsE, fenE, 100).uci === 'e1d1') eOldDraw += 1;
    }
    out.E = { eDraw, eOldDraw };

    // F. Normal position: the accuracy target still decides (no repetition involved).
    const g4 = new ChessGame();
    const candsF = [cand('e2', 'e4', 30, 1), cand('d2', 'd4', 25, 2), cand('g1', 'f3', -40, 3), cand('a2', 'a4', -160, 4)];
    const picks = {};
    for (let i = 0; i < 200; i += 1) { const u = StockfishWasm.selectBotMove({ candidates: candsF, game: g4, fen: g4.fen(), targetForThisMove: 100 }).move.uci; picks[u] = (picks[u] || 0) + 1; }
    out.F = picks;
    const lowPick = StockfishWasm.selectBotMove({ candidates: candsF, game: g4, fen: g4.fen(), strength: 55, random: () => 0.999 }).move.uci;
    out.Flow = lowPick;

    // G. Computer vs computer: best move unless it is a draw and an equal move exists.
    const strong = StockfishWasm.selectStrongMove({ candidates: candsA, game: g1, fen: fenA });
    out.G = strong.uci;
    out.Gfresh = StockfishWasm.selectStrongMove({ candidates: [cand('e2', 'e4', 30, 1), cand('d2', 'd4', 20, 2)], game: g4, fen: g4.fen() }).uci;
    // H. No game supplied (old callers): still works.
    out.H = StockfishWasm.selectBotMove({ candidates: candsF, game: null, fen: g4.fen(), targetForThisMove: 100 }).move.uci;

    // I. Reject a PV that returns to the same position even before it reaches a formal draw.
    const g5 = new ChessGame();
    const loopPv = { ...cand('g1', 'f3', 0, 1), pv: ['g1f3', 'g8f6', 'f3g1', 'f6g8'] };
    const quiet = { ...cand('e2', 'e4', -5, 2), pv: ['e2e4', 'e7e5', 'g1f3'] };
    const loopPick = StockfishWasm.selectBotMove({ candidates: [loopPv, quiet], game: g5, fen: g5.fen(), targetForThisMove: 100 });
    out.I = { move: loopPick.move.uci, pvRepeat: loopPick.look.pvRepeat };
    return out;
  });
  check(unit.A.oldRepeats > 250, `old rule walks into the threefold draw (${unit.A.oldRepeats}/300 times) - the reported bug`);
  check(unit.A.newRepeats === 0 && unit.A.newDraws === 0, `new rule never plays the threefold-repetition move (${unit.A.newRepeats} of 300)`);
  check(unit.A.untouched, 'looking ahead does not change the live game (history, redo stack, repetition counts)');
  check(unit.B === 'f6g8', `a clearly losing bot may still take the draw (${unit.B})`);
  check(unit.C === 'f6g8', `a draw is kept when every alternative loses material (${unit.C})`);
  check(unit.D.dOld > 250 && unit.D.dRepeat === 0, `2nd repetition avoided for an equal move (old ${unit.D.dOld}/300, new ${unit.D.dRepeat}/300)`);
  check(unit.E.eOldDraw > 150 && unit.E.eDraw === 0, `50-move draw avoided with a pawn move (old ${unit.E.eOldDraw}/200, new ${unit.E.eDraw}/200)`);
  check((unit.F.e2e4 || 0) + (unit.F.d2d4 || 0) === 200, `target 100 still picks the best moves (${JSON.stringify(unit.F)})`);
  check(unit.Flow === 'g1f3', `lower strength selects a weaker move within its allowed range (${unit.Flow})`);
  check(unit.G !== 'f6g8', `computer-vs-computer avoids the draw move (${unit.G})`);
  check(unit.Gfresh === 'e2e4', `computer-vs-computer keeps the best move when nothing repeats (${unit.Gfresh})`);
  check(['e2e4', 'd2d4'].includes(unit.H), `works when no game object is passed (${unit.H})`);
  check(unit.I.move === 'e2e4', `bot avoids a predicted PV cycle when an equal non-looping move exists (${JSON.stringify(unit.I)})`);
  console.log('  scripted candidate scenarios: checked');

  // ---- 2. Real Stockfish: queen + king vs a lone king that just walks back and forth. -----------
  // The reported bug: the bot king kept making the same move and the game ended as a draw.
  const real = await page.evaluate(async () => {
    const games = [];
    for (const strength of [20, 40, 60, 80, 86, 100]) {
    enterWorkspaceFromLobby('play');
    AppState.mode = 'bot';
    AppState.bot = { ...AppState.bot, enabled: true, humanSide: 'b', targetAccuracy: strength, accuracyValues: [], thinking: false, timer: null, watchdog: null };
    const g = AppState.game;
    g.load('8/8/8/4k3/8/8/Q7/4K3 w - - 0 1');
    const log = [];
    let kingMoves = 0, queenMoves = 0;
    while (g.history.length < 120 && !g.inDraw() && !g.inCheckmate()) {
      const choice = await StockfishWasm.chooseMove(g.fen(), strength, AppState.bot.accuracyValues, g);
      if (!choice) break;
      AppState.bot.accuracyValues.push(choice.estimatedAccuracy);
      const played = g.move({ from: choice.from, to: choice.to, promotion: choice.promotion || undefined });
      if (!played) break;
      if (/^K/.test(played.san)) kingMoves += 1; else queenMoves += 1;
      log.push(played.san);
      if (g.inDraw() || g.inCheckmate()) break;
      const legal = g.legalMoves().slice().sort((a, b) => a.from - b.from || a.to - b.to);
      if (!legal.length) break;
      // the lone king always takes its first legal move, so it shuffles
      if (!g.move({ from: ChessGame.sqToAlgebraic(legal[0].from), to: ChessGame.sqToAlgebraic(legal[0].to) })) break;
    }
    games.push({ strength, plies: g.history.length, mate: g.inCheckmate(), draw: g.inDraw(), threefold: g.inThreefoldRepetition(), fifty: g.halfMoves >= 100, log: log.slice(0, 12) });
    }
    return games;
  });
  real.forEach((game, i) => {
    check(!game.draw, `real Stockfish ${game.strength}%, K+Q vs K game: no draw (${game.plies} plies, threefold ${game.threefold}, 50-move ${game.fifty})`);
    check(game.mate, `real Stockfish ${game.strength}%, K+Q vs K game: bot checkmates (${game.plies} plies)`);
  });
  console.log(`  real games K+Q vs K: ${real.map((game) => `${game.strength}% ${game.plies} plies mate=${game.mate}`).join(', ')}`);

  // ---- 3. The bot loop passes the live game to the engine -------------------------------------
  const wired = await page.evaluate(async () => {
    enterWorkspaceFromLobby('play');
    AppState.mode = 'bot';
    AppState.bot = { ...AppState.bot, enabled: true, humanSide: 'w', targetAccuracy: 80, accuracyValues: [], thinking: false, timer: null, watchdog: null };
    AppState.game.reset();
    let seen = null;
    const original = StockfishWasm.chooseMove;
    StockfishWasm.chooseMove = (fen, target, values, game) => { seen = game === AppState.game; return Promise.resolve({ from: 'e7', to: 'e5', promotion: null, estimatedAccuracy: 90 }); };
    AppState.game.move({ from: 'e2', to: 'e4' });
    queueBotReply();
    await new Promise((r) => setTimeout(r, 700));
    const plies = AppState.game.history.length;
    StockfishWasm.chooseMove = original;
    return { seen, plies };
  });
  check(wired.seen === true, 'queueBotReply passes the live game to chooseMove');
  check(wired.plies === 2, `bot reply is still played (${wired.plies} plies)`);

  check(errors.length === 0, `no JavaScript errors (${errors.join(' | ')})`);
  await context.close();
} finally {
  if (browser) await browser.close();
  server.close();
}

console.log(`\n${failures.length ? `${failures.length} FAILED of ${checks}` : `All ${checks} bot selection checks passed.`}`);
if (failures.length) process.exitCode = 1;
