# Chess Opening Academy — Local Stockfish build

This package preserves the existing Chess Opening Academy HTML project and switches its Stockfish integration to the supplied local Stockfish 19 Lite single-threaded WebAssembly build.

## Files

```text
Chess_Opening_Academy_Stockfish_Local/
├── Chess_Opening_Academy_Lobby.html
├── README.md
└── engine/
    ├── stockfish-19-lite-single.js
    └── stockfish-19-lite-single.wasm
```

The JavaScript engine file is itself the Web Worker entry point. There is no separate worker JS file in the supplied build. Keep the JS and WASM together and keep their names unchanged; the worker resolves the matching WASM next to its JS file.

## Run locally

Do not open the HTML with `file://`; Chrome blocks local Web Workers in that mode. Start a local HTTP server in this folder instead:

### Python

```bash
python -m http.server 8000
```

Then open `http://localhost:8000/Chess_Opening_Academy_Lobby.html`.

### Android Chrome

Host this folder on an HTTPS static host (for example, your own GitHub Pages deployment) or serve it from a computer on the same Wi-Fi and open `http://COMPUTER_LAN_IP:8000/Chess_Opening_Academy_Lobby.html` on the phone. Do not use `localhost` on the phone to reach the computer; `localhost` would refer to the phone itself.

## Engine behavior

- Stockfish engine files are loaded only from `./engine/`.
- The engine runs in a Web Worker and uses single-threaded WASM, so it does not require SharedArrayBuffer / cross-origin isolation.
- UCI initialization (`uci` / `uciok` / `isready` / `readyok`) is performed before bot or analysis use.
- Position analysis and candidate moves use Stockfish, without the bot-quality target reducing engine strength.
- Bot move quality is selected from Stockfish MultiPV candidates. The selected percentage is a target average, not a guaranteed percentage or Elo rating.
- Full-game review analyzes the played move against Stockfish's unrestricted best candidate, then reports estimated accuracy and centipawn-loss classifications.

## License

The supplied Stockfish.js build identifies itself as GPL-3.0 in its source header. Preserve that license notice and comply with the applicable GPL terms when redistributing modified copies.

## Mobile game controls

The in-game bottom bar now includes:

- **Flip** — rotates the board view only; it does not change who controls White or Black.
- **Switch** — shown only in bot games; transfers control to the other color without resetting the current board position. The bot responds automatically if it is then the bot's turn.

The same Switch action is also available in the desktop board toolbar during bot games.
