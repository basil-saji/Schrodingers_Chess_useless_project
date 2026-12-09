# Schrödinger's Chess — Stockfish 19 Derived Engine

Select **Stockfish 19 (experimental)** or **Legacy** before starting singleplayer. This branch originated from `single` at `85185358b1d2fa5a836386ee904d09e3d4bfb1b2`. Its compatibility-gated baseline was `06c774857e271c9c66ac60f374300eaedbcd682f`. Multiplayer continues to use the TypeScript referee.

## Variant engine

The patch modifies the C++ engine derived from [Stockfish 19](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19), commit `edb0d9db6731067ec50ce619ff372b463bc4dd5d), via [Stockfish.js 19.0.1](https://github.com/nmrugg/stockfish.js/tree/v19.0.1). The UCI identity includes `Schrodinger-v1`. The application requires that identity before transferring a position.

- Back-rank pawns remain pawns. They attack and advance according to color and promote only on a legal move to their promotion rank. The patch gives every pawn square an actual Zobrist key and updates the promotion hash accordingly.
- The seventh FEN field `dp=<hex>` encodes the still eligible double-advance squares as an A1-low bitboard. Generation and TT move validation consult it. Moves and captures clear affected rights, a null move preserves them, and make/unmake restores them with the other position state. Rights contribute to the position and pawn hashes. The adapter reconstructs the reversible history needed for threefold repetition.
- Royal pieces come from movement powers. The engine checks its own royal's safety after a capture, including an opposing royal capture. Royal capture ends the search line as a win. Castling checks the transit square and the final occupancy with the rook moved. En passant is available only when the resulting occupancy leaves the capturer's royal safe.
- Search and perft honor checkmate, stalemate, automatic fifty-move draws, threefold repetition, and the referee's insufficient-material policy. The patch removes Stockfish's twofold search-cycle shortcut. Standard Syzygy tables are disabled in the WASM build.
- The bundled Lite NNUE uses its original weights and piece-square features. For upstream builds with the full features, the patch excludes untrained back-rank pawn threat and pawn-pair indices symmetrically in full and incremental evaluation. Stockfish retains iterative deepening, alpha-beta/PVS, transposition tables, quiescence, and move ordering. Ordinary chess training leaves the accuracy of unusual pawn and royal evaluations unverified.

## Browser search

Public observations and observer-specific beliefs supply up to three representative worlds. The adapter passes only hypothetical resolved assignments to a persistent, single-threaded Stockfish worker. The joint sampler conditions on the public fact that a game in progress has both royals alive. This excludes royal power for captured pieces while retaining their other inventory constraints. The scheduler can resample other terminal hypotheses within the same budget and records that event. For each playable world, the worker checks Stockfish's legal root set against the referee before using scores.

MultiPV discovers promising common moves, then `searchmoves` evaluates them in every distinct world. Duplicate draws keep their empirical mass without repeating UCI work. Mate scores and centipawns use separate scales, with a downside penalty. A candidate needs valid evaluations in every represented world. The referee validates ranked intents against the actual board before any move is applied. Independently searched continuations still approximate play under hidden information, since each search sees all powers in its own hypothetical world.

The existing 1,800 ms includes inference, readiness, discovery, and evaluation. A bounded reserve remains for Legacy if initialization, sampling, parity, coverage, or the UCI deadline prevents a Stockfish decision. The UI and debug export report the engine used, failure category, search coverage, and timings. The persistent worker uses exact cached assets after the PWA has installed them. It starts offline from local blobs and releases both URLs once UCI is ready.

## Build and reproduce

From the repository root use `npm ci`, `npm run dev`, `npm run build`, and `npm test`. Rebuilding the engine requires Bash, GNU Make, Python, Node, and Emscripten **6.0.9**. With the SDK activated, run these commands from `src`.

```bash
bash ai/stockfish/variant/build.sh /tmp/stockfish-variant-wasm
bash ai/stockfish/variant/build.sh /tmp/stockfish-variant-native native
```

The build verifies the archived source and embedded Lite net, applies the [C++ patch](variant/sf19-schrodinger.patch) with zero fuzz, and uses the pinned build lockfile. The WASM target uses SIMD, full LTO, Asyncify for single-thread cancellation, and the embedded `nn-61e7af4bb97d.nnue` network. See the [source notice](vendor/SOURCE.md) for corresponding source and checksums.

From the repository root, point the differential tests at either the generated WASM loader or a native binary. The full-game test uses resolved referee positions to isolate C++ rule compatibility. It runs fixed-depth self-play and games against seeded random legal moves. Hidden-information gameplay is exercised separately through the browser worker.

```bash
SCHRODINGER_STOCKFISH=/tmp/stockfish-variant-wasm/stockfish-19-schrodinger.js \
SCHRODINGER_OPENINGS=1000 SCHRODINGER_GAMES=100 SCHRODINGER_REPORT=/tmp/stockfish-games.json \
npm test -- --config src/ai/stockfish/variant/vitest.config.mjs --reporter verbose --disableConsoleIntercept
```

From `src`, the production browser replay uses the real controller and workers. Set `CHROME_PATH` for Edge or a non-default Chromium install.

```bash
node ai/replayWorkerIncident.mjs working stockfish
SCHRODINGER_BROWSER_PLIES=80 node ai/replayWorkerIncident.mjs working stockfish-random 1 /tmp/browser-games.json
SCHRODINGER_RANDOM_REPORT=/tmp/browser-games.json node ai/replayWorkerIncident.mjs working stockfish-tactics
SCHRODINGER_GAME_EXPORT=/path/to/game.md node ai/replayWorkerIncident.mjs working stockfish-replay
```

## Measurements

The WASM differential run searched 1,000 playable randomized White starts and 988 subsequent Black positions. Seven additional initial layouts already had no legal move under the referee and were tracked separately. The generator currently labels such layouts as playing. That referee behavior is outside the engine patch.

One hundred fixed-depth WASM games ended under referee rules. Every root matched the referee, including the random opponent's turns. The games contained 5,062 legal plies, with 4,472 actual Stockfish searches, 88 checkmates, eight threefold draws, and four royal captures. The differential fixtures also verified three-ply perft, pawn-right keys, state transitions, royal capture, castling, promotion, en passant, fifty-move draws, and a third occurrence as a terminal UCI root.

The supplied 47-ply game was replayed with the actual Edge workers at all 24 recorded AI positions. The old build used Legacy 24 times because of back-rank pawns. The final variant replay used Stockfish on 21 turns, including 15 analyses spanning three distinct worlds. It used Legacy twice during initialization and once at a UCI deadline. No turn fell back for rules compatibility, and every resulting ranking supplied a referee-accepted move. Wall-time median and p95 were 1,450 ms and 1,608 ms on the final replay, compared with 1,608 ms and 1,803 ms on the baseline. These local measurements establish no playing-strength advantage.

The WASM is 1,848,985 bytes uncompressed (about 1.20 MB gzip) and the loader is 28,230 bytes. A desktop Node cold start with a 16 MiB hash took 436 ms, an idle `isready` round trip took 0.50 ms, and one 300 ms search returned in 306 ms. Peak process RSS including Node was 109 MiB. The first warm decision in the final Edge replay reported 1,524 ms of cold UCI startup. Browser worker peak memory and physical mobile performance remain unmeasured.

The production PWA smoke test upgraded from the previous service worker, removed its obsolete WASM cache, and read the new 1,848,985-byte asset offline. It performed two genuine Stockfish decisions after the upgrade and exported both. The worker inputs kept opponent powers private, and belief memory persisted between the moves.

The final browser head-to-head completed all four color-swapped games from seeds 411 and 772 under the shared 1,800 ms budget. The results were **1 Stockfish win, 3 Legacy wins, 0 draws**, across 209 plies. Stockfish searched 102 of 104 requested turns (98.1%). Both substitutions occurred during initialization. There were zero compatibility fallbacks, worker exceptions, illegal moves, and emergency referee decisions. Requested Stockfish turns had a 1,447 ms median and 1,459 ms p95. Requested Legacy turns had a 1,607 ms median and 1,801 ms p95.

The offline referee audit found no missed immediate wins, one avoidable immediate winning reply allowed by Stockfish, and none allowed by Legacy. Stockfish captured 82.1 pawn-equivalents in 102 actual moves. Legacy captured 138.6 in 107 actual moves, including the two substitutions. These are outcome and tactical counts for two paired arrangements. The offline audit sees the resolved board and supplies no input to the live AI.

With Edge DevTools configured for 2× CPU throttling, the final compatibility probe completed three genuine cross-world decisions out of four. One cold turn used Legacy. The accepted worlds matched the referee in all probes, including the castling, en passant, capture-promotion, and checkmate fixtures.
