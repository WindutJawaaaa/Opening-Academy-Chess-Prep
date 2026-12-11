import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engines = [
  { label: 'Stockfish 19 Full', file: 'stockfish-19-single.js' },
  { label: 'Stockfish 19 Lite fallback', file: 'stockfish-19-lite-single.js' },
];
const MID = 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2P1PN2/PP1NBPPP/R2Q1RK1 w - - 0 9';

async function runEngine(engineInfo) {
  const enginePath = path.join(root, 'www', 'engine', engineInfo.file);
  const engine = spawn(process.execPath, [enginePath], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: engine.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const recent = [];
  let closed = false;
  engine.once('close', () => { closed = true; });

  async function waitForLine(prefix, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      let timer;
      const result = await Promise.race([
        iterator.next(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${prefix}.`)), remaining); }),
      ]).finally(() => clearTimeout(timer));
      if (result.done) throw new Error(`${engineInfo.label} exited. Output: ${recent.slice(-12).join(' | ')}`);
      const line = String(result.value).trim();
      if (!line) continue;
      recent.push(line);
      if (recent.length > 40) recent.shift();
      if (line.startsWith(prefix)) return line;
    }
    throw new Error(`${engineInfo.label} timed out waiting for ${prefix}.`);
  }

  function send(command) {
    if (engine.stdin.destroyed || !engine.stdin.writable) throw new Error(`Could not send UCI command: ${command}`);
    engine.stdin.write(`${command}\n`);
  }

  try {
    send('uci');
    await waitForLine('uciok');
    send('setoption name MultiPV value 3');
    send('isready');
    await waitForLine('readyok');

    send(`position fen ${MID}`);
    send('go depth 10 movetime 1200');
    const info = await waitForLine('info depth ');
    const bestmove = await waitForLine('bestmove ');
    if (!/^bestmove [a-h][1-8][a-h][1-8][qrbn]?(?:\s|$)/.test(bestmove)) {
      throw new Error(`${engineInfo.label} returned an invalid bestmove: ${bestmove}`);
    }
    const scoreLine = [...recent].reverse().find(line => line.startsWith('info depth ') && line.includes('multipv 1 ') && line.includes(' score '));
    if (!scoreLine) throw new Error(`${engineInfo.label} did not return an evaluation line.`);

    send('position startpos');
    send('go depth 6 searchmoves d2d4');
    const constrained = await waitForLine('bestmove ');
    if (!/^bestmove d2d4(?:\s|$)/.test(constrained)) {
      throw new Error(`${engineInfo.label} ignored UCI searchmoves: ${constrained}`);
    }

    console.log(`PASS  ${engineInfo.label}: UCI handshake, MultiPV evaluation, time-boxed search, and searchmoves (${bestmove})`);
  } finally {
    if (!closed && engine.exitCode === null && engine.signalCode === null) {
      try { send('quit'); } catch (_) {}
      engine.stdin.end();
      await Promise.race([
        new Promise(resolve => engine.once('close', resolve)),
        new Promise(resolve => setTimeout(resolve, 3000)),
      ]);
      if (engine.exitCode === null && engine.signalCode === null) engine.kill();
    }
    lines.close();
  }
}

for (const engine of engines) await runEngine(engine);
