# Schrödinger's Chess — Fairy-Stockfish

`single-fair` is an independent experimental branch from `single` at `85185358b1d2fa5a836386ee904d09e3d4bfb1b2`. Run `npm ci` and `npm run dev` from the repository root. Singleplayer uses Fairy-Stockfish by default. Legacy remains available for recovery and benchmark runs. Both use the same TypeScript referee.

## Rules and evaluation

The official WASM port is pinned to `718ebc6801702408f6650598cc52bcf87946696c`. The native Fairy-Stockfish project was inspected at `4779441312a5ddfbee5e340ce46a6b95d23cd421`. The WASM fork supplies the UCI implementation and Asyncify input. The build uses one worker and no shared-memory thread.

- [Configuration](variant/schrodinger.ini) inherits chess movement, promotion choices, castling destinations and en passant. It configures loss on royal extinction, threefold repetition, and the fifty-move rule.
- [C++ patch](variant/schrodinger.patch) adds a `dp=<hex>` FEN field and hashes the original double-advance rights. Make/unmake and null moves preserve the rights correctly, and moving or capturing an eligible pawn consumes its right. The patch aligns effective en passant, castling transit and destination safety, royal capture and king safety, and insufficient material with the referee. It removes the twofold search-cycle shortcut for this variant and checks variant terminal states in search and perft.
- Fairy-Stockfish uses its built-in handcrafted material, mobility, pawn and king evaluation. The browser explicitly selects the variant and turns NNUE off. Neither binary downloads a network. Fairy-Stockfish supports NNUE, but its published network list did not contain a Schrödinger-specific net. The optional comparison requires a network validated for this variant's positions. [Official NNUE catalog](https://fairy-stockfish.github.io/nnue/)

## Browser integration

The existing memory, joint posterior and sampled-world generator run in the AI worker. The adapter uses resolved movement powers from each hypothetical world and reconstructs the reversible suffix for repetition. It sends no referee secrets to Fairy-Stockfish. The scheduler targets five representative worlds, uses MultiPV for candidate discovery, and evaluates legal candidates across distinct worlds. A single distinct position receives one MultiPV search. Duplicate samples retain their probability mass, and the decision uses the weighted scores and downside risk. The referee applies a legal ranked intent at the end.

The landing page prewarms Fairy. The worker signals Fairy readiness after it verifies the WASM build identity, loads the Schrödinger variant, disables NNUE and receives UCI `readyok`. Play can start while preparation runs. The first AI decision starts its 2,500 ms clock after readiness and includes sampling, discovery, evaluation, verification and bounded recovery. One failed preparation is retried. The match displays its preparation status and identifies emergency decisions.

Rematches keep the WASM instance and clear the UCI game state and sampled posterior before searching. Cancelling a turn invalidates its request while any native timed command finishes. The worker drains `bestmove` before issuing another search and retires unresponsive sessions. Single-threaded native search uses `movetime`. The scheduler allows up to 150 ms after a command's allocation to drain a delayed reply, staying within the turn budget and rebalancing later slots. Debug exports record Fairy readiness, recovery, late replies, effective budget, search coverage, requested and applied engine, and fallback reason. The PWA caches a matching content-hashed loader and WASM pair for offline startup.

### Concealment experiment

The experiment defaults to off. Set `VITE_FAIRY_CONCEALMENT=1` for an opt-in development or production build. It counts the consistent original power assignments before and after a candidate's public movement, using the same geometry and inventory constraints as inference. The log ratio estimates revealed bits from public movement and special-move evidence. It omits check evidence and the opponent's private observations. It uses up to 16 ms of the existing budget and can reorder only close centipawn candidates that remain within 15 cp of the baseline in each sampled world. Checked positions, mate scores and shallow searches keep the original order. Enabled exports record the baseline, estimated disclosure, change and elapsed time.

### Royal safety and search presets

The [royal-safety report](ROYAL-SAFETY.md) documents the recorded F7→F6 rejection and the candidate policy. Singleplayer targets five representative draws at 2,500 ms. Equivalent positions share their search and retain their sample weight. The three-world, 1,800 ms compatibility preset remains available internally. See the [production benchmark](PRODUCTION-SEARCH.md) for the combined configuration.

### Tactical verification experiment

Tactical verification is on by default. Set `VITE_FAIRY_TACTICAL_VERIFICATION=0` before building or starting the dev server to disable it. It checks promising moves using legal replies in additional evidence-consistent worlds, and records sampled mate confidence, defender witnesses and ranking adjustments in Game Debug Export. Concealment remains independent and off by default. See the [tactical verification report](TACTICAL-VERIFICATION.md) for the original three-world experiment.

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
FAIRY_SEEDS=411 FAIRY_PLIES=140 node ai/replayWorkerIncident.mjs working fairy-concealment 1 /tmp/concealment.json
FAIRY_SEEDS=29 FAIRY_PLIES=75 node ai/replayWorkerIncident.mjs working fairy-concealment 1 /tmp/concealment-29.json
```

After `npm run build`, run the production UI smoke test from `src` with `node ai/fairy/browserSmoke.mjs ../dist normal`. Run it again with `slow`, `offline`, `recovery` and `drain` for throttled cold WASM startup, offline PWA reload, an injected worker load failure and a delayed `bestmove` response. Set `FAIRY_SMOKE_EXPECT_CONCEALMENT=1` when checking a build made with `VITE_FAIRY_CONCEALMENT=1`.

## Measured results

### Lifecycle and concealment

The previous production build reproduced the first-turn failure in Edge with 4× CPU throttling and a 1.6 s WASM response delay. It exported `Fairy-Stockfish initialization pending`, zero searched worlds, and an applied Legacy move. The revised build completed and applied Fairy's first decision in 12/12 seeded games across normal, throttled, offline and injected worker-load failure runs. That includes both AI colors, a rematch during an active turn, and returning through the landing page. Effective search budgets were 1,778–1,799 ms. The throttled test measured 2.53 s WASM readiness. Offline and normal games reused one worker, and injected recovery used exactly two workers. The controller kept the referee powers out of worker requests. A separate unseeded investigation reached Fairy cross-world search but required a referee fallback when no ranked intent was legal in the actual hidden position. Physical mobile performance remains unverified.

A separate Edge regression delayed the first real WASM `bestmove` reply by 130 ms. With initialization already complete, the build before the drain-window fix reproduced `Fairy-Stockfish UCI deadline (go movetime)` during candidate discovery. The fixed build applied all three first moves from Fairy, including the reply received 86 ms after its allocation. It kept the native search allocation and total decision budget unchanged. Three further throttled starts passed with the concealment build enabled and its diagnostics present.

The concealment comparison used seeds 411 and 29 with colors swapped. With concealment as Black on seed 411, the game ended in a checkmate win at 58 plies. The other three games were incomplete at their 140- or 75-ply caps. Both settings search the same way unless the disclosure test changes candidate order.

| Measurement | Concealment on | Concealment off |
| --- | ---: | ---: |
| Fairy decisions | 174/174 | 174/174 |
| Budget, initialization or worker failures | 0 | 0 |
| Missed immediate wins / allowed immediate winning replies | 0 / 0 | 0 / 1 |
| Mean bits disclosed per move, movement model | 0.491 | 0.568 |
| Median / p95 decision time | 1,430 / 1,446 ms | 1,429 / 1,442 ms |

Concealment estimated disclosure for 23 baseline moves and changed one choice. Its estimate for that move fell from 1.807 to 0.485 bits. The longest measurement took 9.5 ms. These games are insufficient to establish playing-strength benefit.

### Original variant and engine comparisons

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
