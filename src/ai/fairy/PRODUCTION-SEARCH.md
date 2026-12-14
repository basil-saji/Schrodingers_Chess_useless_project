# Fairy-Stockfish production search

Singleplayer targets five representative worlds and a 2,500 ms decision budget, with tactical verification and royal-safety screening enabled. The browser watchdog is 2,615 ms. WASM initialization remains outside the turn budget. Concealment remains off by default. The compatibility preset is three worlds and 1,800 ms.

- The scheduler searches each distinct UCI position once per phase while retaining all of its representative sample weight. With a single distinct position, it runs one unrestricted MultiPV search. With two or three distinct positions, it divides the remaining time among those positions. With more, discovery uses the highest-weight world and up to two others prioritized by legal-move differences. Cross-world evaluation still checks each distinct world.
- Discovery leaves more time for cross-world evaluation and yields to the public, safety-screened candidates when its slot runs short. The constrained evaluation limits competing roots, while preserving an entry for every representative world with a disjoint legal set. The referee still checks the ordered moves and retains its emergency choices.
- A 265 ms end-of-turn reserve accommodates UCI reply draining, up to 45 ms for legal tactical probes, and finalization or recovery. Directed alternatives test missed replies within the existing budget and contribute no representative weight. The verifier keeps the existing small, capped risk adjustment. A plausible defense can reduce confidence without ruling out an otherwise strong move.

## Benchmark method

The four arms use the same scheduler. A and B use the compatibility preset, and C and D use the production budget. B and D enable verification. Historical Fairy at `9cb577b` is measured separately. The replay uses the rejected F7→F6 opening and both tactical exports, with recorded moves replayed independently of AI suggestions. The full-game pairs swap colors on each fixed starting map. The offline referee audits actual legality and immediate net material exposure after one available recapture. Actual hidden powers stay out of worker requests.

The harness records elapsed decision time, native nodes, completed depth, distinct worlds, rejections, and fallbacks. Browser CPU is the sum of Chromium process CPU-time deltas reported by DevTools for processes present at the end of the run. It includes browser overhead and misses processes that exited before the final snapshot. CPU from mixed matches describes both arms together. Wall-time UCI searches can vary on reruns, especially when browser batches overlap.

## Matched regression positions

Each arm evaluated 25 decisions across five repeatable seeds. The recorded positions were the rejected royal move, the queen blunder at ply 46, and the three mate-defense positions at plies 43, 45 and 47. A turn with a rejection can still apply another Fairy-scored move. The two safety alternatives are labeled separately from Fairy-scored moves and emergency fallback.

| Arm | Worlds / budget / verification | Fairy-scored / safety | Turns with a rejected candidate | False mate-in-one calls | Immediate exposures ≥500 cp | Median depth / nodes / distinct worlds | Median / p95 ms | Browser CPU s |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 3 / 1,800 ms / off | 24 / 1 | 1 | 2 | 3 | 10 / 130,474 / 3 | 1,461 / 1,525 | 46.4 |
| B | 3 / 1,800 ms / on | 24 / 1 | 2 | 0 | 1 | 12 / 236,308 / 3 | 1,456 / 1,510 | 58.5 |
| C | 5 / 2,500 ms / off | 25 / 0 | 3 | 0 | 0 | 12 / 591,797 / 4 | 2,148 / 2,167 | 82.6 |
| D | 5 / 2,500 ms / on | 25 / 0 | 3 | 0 | 0 | 12 / 518,115 / 4 | 2,152 / 2,185 | 86.1 |

No arm used emergency fallback, missed an immediate win, or allowed an immediate winning reply in these positions. A selected H2→C2 twice and allowed the legal A1→C2 knight capture both times. D selected H2→B8 in all five repeats. The larger search also avoided that capture with verification off in this particular suite. D's verifier changed four search leaders across the suite and took 4.0 ms at the median and 12.5 ms at p95. Ten of its 25 turns searched only two or three distinct positions. The separate deduplication test exercised five equivalent draws and observed one native search with full sample weight.

## Color-swapped browser games

Results are from D's perspective. Each pair uses one fixed starting layout. CPU totals cover both arms and include browser overhead.

| Opponent | Layout seed | D as White | D as Black | Browser CPU seconds |
| --- | ---: | --- | --- | ---: |
| A, 3 worlds / 1,800 ms, verifier off | 411 | Loss, checkmate at 102 plies | Win, checkmate at 102 plies | 236.2 |
| B, 3 worlds / 1,800 ms, verifier on | 29 | Win, checkmate at 95 plies | Win, checkmate at 34 plies | 127.4 |
| C, 5 worlds / 2,500 ms, verifier off | 137 | Win, checkmate at 99 plies | Win, checkmate at 94 plies | 270.5 |
| Previous Fairy `9cb577b` | 411 | Loss, checkmate at 68 plies | Win, checkmate at 72 plies | 132.4 |
| Legacy from `single` | 411 | Incomplete at the 110-ply cap | Win, checkmate at 104 plies | 303.9 |

In these eight Fairy games, D applied all 334 moves from Fairy with no referee rejection or emergency fallback. Its immediate material exposures of 500 centipawns or more were 3 vs 5 against A, 2 vs 4 against B, 2 vs 4 against C, and 3 vs 4 against previous Fairy. D allowed two immediate winning replies. Its opponents allowed six. No side missed an immediate win or played a move whose sampled mate-in-one forecast failed the actual-board audit. Median completed depth for D ranged from 9 to 10 across opponents. Against A, its median was 10 versus 11, and its median wall time was 2,149 versus 1,447 ms. D and C had median depth 10 and about 2,150 ms decision time.

D also applied Fairy-scored moves on all 107 turns against Legacy, with no referee rejection, emergency fallback, missed immediate win or allowed immediate winning reply. The ply-capped game contributes tactical and performance observations and carries no match result.

The production default is D. It met the deadline and reliability checks and showed no material tactical regression in these samples. It won seven games, lost two and reached one ply cap across the five color-swapped pairs. The controlled replays showed about 691 ms more median wall time than A. Search depth varied by matchup, with more nodes spread across distinct boards. The full-game sample covers only three starting layouts and cannot establish a general strength gain. Hidden assignments and longer defenses can still evade the representative worlds and the bounded verification probes.

## Production validation

All 128 automated tests and the TypeScript/Vite production builds passed. Edge applied Fairy-scored moves on all 15 first decisions across five default-build browser scenarios. They covered normal games and rematches, offline PWA reload, 4× CPU throttling, worker-load recovery and delayed UCI replies. The export confirmed five target worlds, verification enabled, 2,500 ms configured time, and a 2,615 ms watchdog. Throttled initialization took 2,536 ms and ran outside the turn timer. Three further starts with verification explicitly disabled confirmed that the override leaves the budget and world target in place. Physical mobile play remains unverified.

## Reproduce

Run from `src` with `CHROME_PATH` set to Edge or Chromium when needed. Use one replay command per arm to get separate CPU measurements.

```bash
FAIRY_ARM=A node ai/replayWorkerIncident.mjs working fairy-combined-replay 1 /tmp/fairy-A.json
FAIRY_ARM=B node ai/replayWorkerIncident.mjs working fairy-combined-replay 1 /tmp/fairy-B.json
FAIRY_ARM=C node ai/replayWorkerIncident.mjs working fairy-combined-replay 1 /tmp/fairy-C.json
FAIRY_ARM=D node ai/replayWorkerIncident.mjs working fairy-combined-replay 1 /tmp/fairy-D.json
FAIRY_OPPONENT_ARM=A FAIRY_SEEDS=411 FAIRY_PLIES=110 node ai/replayWorkerIncident.mjs working fairy-combined-match 1 /tmp/fairy-D-A.json
FAIRY_OPPONENT_ARM=B FAIRY_SEEDS=29 FAIRY_PLIES=110 node ai/replayWorkerIncident.mjs working fairy-combined-match 1 /tmp/fairy-D-B.json
FAIRY_OPPONENT_ARM=C FAIRY_SEEDS=137 FAIRY_PLIES=110 node ai/replayWorkerIncident.mjs working fairy-combined-match 1 /tmp/fairy-D-C.json
FAIRY_RIVAL=previous FAIRY_SEEDS=411 FAIRY_PLIES=110 node ai/replayWorkerIncident.mjs working fairy-combined-match 1 /tmp/fairy-D-previous.json
FAIRY_RIVAL=legacy FAIRY_SEEDS=411 FAIRY_PLIES=110 node ai/replayWorkerIncident.mjs working fairy-combined-match 1 /tmp/fairy-D-legacy.json
```
