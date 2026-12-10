import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const enginePath = path.join(root, 'www/engine/stockfish-19-lite-single.js');
const engine = spawn(process.execPath, [enginePath], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
const lines = createInterface({ input: engine.stdout });
const lineIterator = lines[Symbol.asyncIterator]();
const recentLines = [];
const engineError = new Promise((_, reject) => {
  engine.once('error', reject);
});

async function waitForLine(prefix, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let timer;
    const remaining = deadline - Date.now();
    const result = await Promise.race([
      lineIterator.next(),
      engineError,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${prefix}.`)), remaining);
      }),
    ]).finally(() => clearTimeout(timer));

    if (result.done) {
      throw new Error(`Stockfish exited while waiting for ${prefix}. Output: ${recentLines.join(' | ')}`);
    }

    const line = result.value.trim();
    if (!line) continue;
    recentLines.push(line);
    if (recentLines.length > 12) recentLines.shift();
    if (line.startsWith(prefix)) return line;
  }

  throw new Error(`Timed out waiting for ${prefix}. Output: ${recentLines.join(' | ')}`);
}

function send(command) {
  if (engine.stdin.destroyed || !engine.stdin.writable) {
    throw new Error(`Could not send UCI command: ${command}`);
  }
  engine.stdin.write(`${command}\n`);
}

try {
  send('uci');
  await waitForLine('uciok');

  send('isready');
  await waitForLine('readyok');

  send('position startpos');
  send('go depth 5');
  const bestmove = await waitForLine('bestmove ');
  if (!/^bestmove [a-h][1-8][a-h][1-8][qrbn]?(?:\s|$)/.test(bestmove)) {
    throw new Error(`Stockfish returned an invalid bestmove: ${bestmove}`);
  }

  console.log(`PASS  Stockfish UCI handshake and start-position search (${bestmove})`);
} finally {
  if (engine.exitCode === null && engine.signalCode === null) {
    engine.stdin.write('quit\n');
    engine.stdin.end();
    await Promise.race([
      new Promise((resolve) => engine.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (engine.exitCode === null && engine.signalCode === null) engine.kill();
  }
  lines.close();
}
