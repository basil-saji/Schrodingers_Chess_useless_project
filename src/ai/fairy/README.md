# Schrödinger's Chess — Fairy-Stockfish

`single-fair` is an independent experimental branch from `single` at `85185358b1d2fa5a836386ee904d09e3d4bfb1b2`. Run `npm ci` and `npm run dev` from the repository root. Choose **Fairy-Stockfish (experimental)** in the singleplayer menu. Legacy is the default. Both use the same TypeScript referee.

## Rules and evaluation

The official WASM port is pinned to `718ebc6801702408f6650598cc52bcf87946696c`. The native Fairy-Stockfish project was inspected at `4779441312a5ddfbee5e340ce46a6b95d23cd421`. The WASM fork supplies the UCI implementation and Asyncify input. The build uses one worker and no shared-memory thread.

- [Configuration](variant/schrodinger.ini) inherits chess movement, promotion choices, castling destinations and en passant. It configures loss on royal extinction, threefold repetition, and the fifty-move rule.
- [C++ patch](variant/schrodinger.patch) adds a `dp=<hex>` FEN field and hashes the original double-advance rights. Make/unmake and null moves preserve the rights correctly, and moving or capturing an eligible pawn consumes its right. The patch aligns effective en passant, castling transit and destination safety, royal capture and king safety, and insufficient material with the referee. It removes the twofold search-cycle shortcut for this variant and checks variant terminal states in search and perft.
- Fairy-Stockfish uses its built-in handcrafted material, mobility, pawn and king evaluation. The browser explicitly selects the variant and turns NNUE off. Neither binary downloads a network. Fairy-Stockfish supports NNUE, but its published network list did not contain a Schrödinger-specific net. The optional comparison requires a network validated for this variant's positions. [Official NNUE catalog](https://fairy-stockfish.github.io/nnue/)

## Browser integration

The existing memory, joint posterior and sampled-world generator run in the AI worker. The adapter uses resolved movement powers from each hypothetical world and reconstructs the reversible suffix for repetition. It sends no referee secrets to Fairy-Stockfish. The scheduler uses up to three representative worlds, discovers common candidates with MultiPV, and evaluates them with constrained root searches in each distinct world. Duplicate samples retain their probability mass, and the decision uses the weighted scores and downside risk. The referee applies a legal ranked intent at the end.

The 1,800 ms allowance includes sampling, UCI initialization, discovery, evaluation and the bounded Legacy recovery reserve. The worker drains each command response before starting another. Single-threaded search stops at its engine time allocation. An unresponsive worker is retired and its results cannot settle a later command. Debug exports distinguish search coverage, actual backend, and failure category. The PWA caches a matching content-hashed loader and WASM pair for offline startup.

## Build and test

Run `npm run build` and `npm test` at the repository root. To rebuild from corresponding source, activate Emscripten 6.0.9 and run these commands from `src` using Bash.

```bash
bash ai/fairy/variant/build.sh /tmp/fairy-wasm
bash ai/fairy/variant/build.sh /tmp/fairy-native native
```

The production bundle serves the pinned archive, variant configuration, exact patch, build scripts, and GPLv3 license under `/fairy-source/`. The app precaches the playable binary, without prefetching the corresponding-source downloads. [Source provenance](vendor/SOURCE.md)

Run the resolved-board differential test from the root. It checks legal roots, perft continuations, position transitions and hashes, royal capture, promotions, castling, en passant and terminal draws. The fixed-depth games exercise real search and use complete board knowledge as a rules test.

```bash
SCHRODINGER_STOCKFISH=/tmp/fairy-wasm/fairy-schrodinger.js SCHRODINGER_OPENINGS=1000 \
  SCHRODINGER_GAMES=100 SCHRODINGER_REPORT=/tmp/fairy-games.json \
  npm test -- --config src/ai/fairy/variant/vitest.config.mjs --reporter verbose --disableConsoleIntercept
```

Run the production controller and browser-worker benchmarks from `src`. Set `CHROME_PATH` if using a non-default Chromium build. The comparison builds Legacy directly from `single` and the Stockfish 19 opponent directly from the verified `single-derived` commit. Each color uses its own observer-scoped beliefs, and both colors receive the same budget.

```bash
node ai/replayWorkerIncident.mjs working fairy-smoke
FAIRY_RIVAL=legacy node ai/replayWorkerIncident.mjs working fairy-positions
FAIRY_RIVAL=stockfish19 node ai/replayWorkerIncident.mjs working fairy-positions
FAIRY_SEEDS=411 FAIRY_RIVAL=legacy node ai/replayWorkerIncident.mjs working fairy-match 1 /tmp/vs-legacy.json
FAIRY_SEEDS=411 FAIRY_RIVAL=stockfish19 node ai/replayWorkerIncident.mjs working fairy-match 1 /tmp/vs-stockfish19.json
```

## Measured results

- The native and WASM rule suites each passed 1,000 playable White openings, 988 ensuing Black decisions, and 100 fixed-depth resolved games. Seven additional seeded arrangements had no legal opening move according to the referee. The WASM batch checked 6,312 legal plies, including 5,885 Fairy-Stockfish searches, and ended with 91 checkmates, five royal captures, and four threefold draws.
- The production Edge PWA loaded the 1,419,752-byte asset after an update and completed a genuine three-world decision with the network and test server disabled. The debug export contained the selected backend and search scores. Belief memory persisted across turns and the inspected worker inputs kept opponent movement powers hidden.
- On ten recorded tactical positions per foundation, Legacy and Stockfish 19 each handled all ten requests. Fairy-Stockfish handled 16 of its 20 requests across both comparisons. All four substitutions were cold initialization. None of the sampled decisions missed an available immediate win or allowed an immediate winning reply in the offline referee audit.
- The shipped binary is 1.42 MB before compression. The matching loader is 72.4 kB. One desktop Node run with a 16 MiB hash measured 640 ms cold readiness, 0.79 ms idle UCI readiness, 341 ms for a requested 300 ms search, and 204 MiB peak process RSS. Browser peak memory and physical mobile performance remain unmeasured.

The four browser matches used seed 411, swapped colors, and all ended by checkmate. Across 321 plies, Fairy-Stockfish handled 158 of its 160 requested moves. Its two substitutions were cold initialization. Stockfish 19 had one cold initialization fallback. The referee accepted the applied moves throughout, and neither browser pair recorded a worker error or rules-compatibility fallback.

| Opponent | Fairy W–D–L | Fairy use | Opponent use | Fairy decision median / p95 | Opponent decision median / p95 |
| --- | --- | --- | --- | --- | --- |
| Legacy | 0–0–2 | 84/85 | 86/86 | 1,450 / 1,462 ms | 1,606 / 1,806 ms |
| Stockfish 19 Lite | 1–0–1 | 74/75 | 74/75 | 1,450 / 1,467 ms | 1,449 / 1,462 ms |

The offline referee audit counted no missed immediate wins in either pair. Fairy-Stockfish used a median of two distinct searched worlds. Legacy and Fairy-Stockfish share the referee, public evidence, starting assignments and total time allowance. Fairy-Stockfish and Stockfish 19 used the same two-stage orchestration. Their search implementations and evaluation differ, so this sample cannot isolate an evaluation effect or establish a strength advantage.

The same desktop WASM probe measured 1.85 MB, 393 ms cold readiness and 108 MiB peak Node RSS for Stockfish 19 Lite. The Legacy backend has no WASM download. The RSS measurements include the Node process and each reflects one run.
