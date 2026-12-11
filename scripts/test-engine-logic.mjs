// Fast, browser-independent tests for move selection and anti-draw policy.
// The test extracts the real ChessGame/TacticalEvaluator/StockfishWasm source from index.html.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'www', 'index.html'), 'utf8');
const start = html.indexOf('class ChessGame {');
const end = html.indexOf('// ============================================================================\n// 4. CRISP VECTOR SVG CHESS PIECES', start);
if (start < 0 || end < 0) throw new Error('Could not find chess and engine source sections in www/index.html.');

const source = html.slice(start, end) + '\nglobalThis.__engineLogicTest = { ChessGame, StockfishWasm };';
const context = {
  console, Math, Number, String, Object, Array, Map, Set, Promise, Error, URL,
  Worker: function WorkerUnavailableInUnitTest() {},
  document: { baseURI: 'http://localhost/' },
  location: { protocol: 'http:' },
  setTimeout, clearTimeout,
};
vm.createContext(context);
vm.runInContext(source, context, { filename: 'www/index.html#engine-logic' });
const { ChessGame, StockfishWasm } = context.__engineLogicTest;

let checks = 0;
function check(condition, description) {
  checks += 1;
  if (!condition) throw new Error(`FAIL ${description}`);
  console.log(`PASS ${description}`);
}
function play(game, sans) {
  for (const san of sans) if (!game.move(san)) throw new Error(`Illegal setup move: ${san}`);
}
function candidate(from, to, scoreCp, multipv, pv = undefined) {
  return { from, to, promotion: null, scoreCp, multipv, uci: from + to, depth: 8, pv };
}

// A. A third occurrence is avoided when other near-equal moves exist.
const repeated = new ChessGame();
play(repeated, ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']);
const repeatedFen = repeated.fen();
const repeatedSnapshot = JSON.stringify({ fen: repeatedFen, history: repeated.history.length, pos: repeated.posCounts });
const repeatCandidates = [
  candidate('f6', 'g8', 0, 1), candidate('e7', 'e6', 10, 2),
  candidate('d7', 'd5', 20, 3), candidate('a7', 'a6', 30, 4),
];
const repeatPick = StockfishWasm.selectBotMove({ candidates: repeatCandidates, game: repeated, fen: repeatedFen, targetForThisMove: 100 });
check(repeatPick.move.uci !== 'f6g8' && !repeatPick.look.drawNow, 'avoids immediate threefold repetition');
check(JSON.stringify({ fen: repeated.fen(), history: repeated.history.length, pos: repeated.posCounts }) === repeatedSnapshot, 'look-ahead never mutates the live game');

// B. A clearly losing side may accept a draw.
const losingCandidates = [candidate('f6', 'g8', 400, 1), candidate('e7', 'e6', 430, 2), candidate('d7', 'd5', 450, 3)];
check(StockfishWasm.selectBotMove({ candidates: losingCandidates, game: repeated, fen: repeatedFen, targetForThisMove: 100 }).move.uci === 'f6g8', 'accepts a draw when clearly losing');

// C. Do not reject a draw if avoiding it would throw away substantially more material.
const blunderCandidates = [candidate('f6', 'g8', 0, 1), candidate('d7', 'd5', 900, 2), candidate('e7', 'e5', 950, 3)];
check(StockfishWasm.selectBotMove({ candidates: blunderCandidates, game: repeated, fen: repeatedFen, targetForThisMove: 100 }).move.uci === 'f6g8', 'keeps the best drawing move when alternatives are major blunders');

// D. Avoid a second occurrence before it becomes a formal threefold.
const secondRepeat = new ChessGame();
play(secondRepeat, ['Nf3', 'Nf6', 'Ng1', 'Ng8']);
const secondCandidates = [candidate('g1', 'f3', 0, 1), candidate('e2', 'e4', -5, 2), candidate('d2', 'd4', -5, 3)];
check(StockfishWasm.selectBotMove({ candidates: secondCandidates, game: secondRepeat, fen: secondRepeat.fen(), targetForThisMove: 100 }).move.uci !== 'g1f3', 'avoids a second occurrence when an equal alternative exists');

// E. Prefer a pawn move that resets a near-maximum 50-move clock.
const clockGame = new ChessGame('4k3/8/8/8/8/8/4P3/4K3 w - - 99 80');
const clockCandidates = [candidate('e1', 'd1', 300, 1), candidate('e2', 'e4', 290, 2)];
check(StockfishWasm.selectBotMove({ candidates: clockCandidates, game: clockGame, fen: clockGame.fen(), targetForThisMove: 100 }).move.uci === 'e2e4', 'avoids a 50-move-rule draw when a close clock-resetting move exists');

// F. Detect a likely repetition in the PV before the formal threefold threshold.
const startGame = new ChessGame();
const loopingPv = candidate('g1', 'f3', 0, 1, ['g1f3', 'g8f6', 'f3g1', 'f6g8']);
const quietPv = candidate('e2', 'e4', -5, 2, ['e2e4', 'e7e5', 'g1f3']);
const pvPick = StockfishWasm.selectBotMove({ candidates: [loopingPv, quietPv], game: startGame, fen: startGame.fen(), targetForThisMove: 100 });
check(pvPick.move.uci === 'e2e4', 'avoids a predicted PV loop when an equally strong non-looping move exists');

// G. Computer-vs-computer mode applies the same draw avoidance.
check(StockfishWasm.selectStrongMove({ candidates: repeatCandidates, game: repeated, fen: repeatedFen }).uci !== 'f6g8', 'computer-vs-computer avoids the repetition move');

// H. Legacy callers without a game object still work.
const normalCandidates = [candidate('e2', 'e4', 30, 1), candidate('d2', 'd4', 25, 2), candidate('g1', 'f3', -40, 3)];
check(['e2e4', 'd2d4'].includes(StockfishWasm.selectBotMove({ candidates: normalCandidates, game: null, fen: startGame.fen(), targetForThisMove: 100 }).move.uci), 'works when no game-history object is supplied');

// I. Stronger targets search deeper, with explicit per-move time budgets.
const low = StockfishWasm.botSearchParams(60);
const medium = StockfishWasm.botSearchParams(88);
const high = StockfishWasm.botSearchParams(100);
check(low.depth === 10 && medium.depth === 14 && high.depth === 18, 'higher bot targets request deeper searches');
check(low.timeMs === 750 && medium.timeMs === 1300 && high.timeMs === 2200, 'all bot strength tiers have bounded thinking times');

console.log(`\nAll ${checks} engine logic checks passed.`);
