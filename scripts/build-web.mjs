import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'www');
const output = path.join(root, 'dist');
const required = [
  'index.html',
  'engine/stockfish-19-single.js',
  'engine/stockfish-19-single.wasm',
  'engine/stockfish-19-lite-single.js',
  'engine/stockfish-19-lite-single.wasm',
];

const missing = required.filter((file) => !fs.existsSync(path.join(source, file)));
if (missing.length) {
  console.error('Cannot build web app; missing source files:', missing.join(', '));
  process.exit(1);
}

fs.rmSync(output, { recursive: true, force: true });
fs.cpSync(source, output, { recursive: true });

// Stamp the build (commit id from GitHub Actions, otherwise "local") so the installed app shows which build it is.
const buildId = `${(process.env.GITHUB_SHA || 'local').slice(0, 7)} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
const outIndex = path.join(output, 'index.html');
fs.writeFileSync(outIndex, fs.readFileSync(outIndex, 'utf8').replaceAll('__BUILD_ID__', buildId));

const missingOutput = required.filter((file) => !fs.existsSync(path.join(output, file)));
if (missingOutput.length) {
  console.error('Web build is incomplete; missing output files:', missingOutput.join(', '));
  process.exit(1);
}

console.log(`Built static web app from www/ to ${path.relative(root, output)}/.`);
