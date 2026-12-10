import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'www');
const output = path.join(root, 'dist');
const required = [
  'index.html',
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

const missingOutput = required.filter((file) => !fs.existsSync(path.join(output, file)));
if (missingOutput.length) {
  console.error('Web build is incomplete; missing output files:', missingOutput.join(', '));
  process.exit(1);
}

console.log(`Built static web app from www/ to ${path.relative(root, output)}/.`);
