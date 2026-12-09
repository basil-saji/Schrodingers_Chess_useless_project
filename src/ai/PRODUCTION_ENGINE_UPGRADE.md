# Production engine upgrade

Production baseline `463e3eb`. The computational and inference checkpoint is `b654ac8`. The worker still uses a 1,800 ms soft target, at most 45 ms of existing grace, and the existing watchdog. Move authority and hidden assignments stay with the rules engine.

## Integrated changes

- Quiescence generates captures and promotions directly when quiet checks are ineligible. Checked positions still generate every legal evasion. Search children reuse unchanged castling rights and avoid recording transcript metadata. Attack geometry uses the square index for slider paths, skewer probes and pawn shields. Repetition still uses exact placement and effective rights, and the transposition table retains its existing bound and draw semantics.
- Public belief updates infer powers from the observer's check announcement and from observed motion. A normal slider move onto an en passant target now preserves its feasible powers. Roster matching shares equivalent constraints across pieces, including the initial pawn capacity of promoted pieces. Speculative behavior changes weights only.
- Unresolved production roots use bounded expected points for sampled wins, losses and draws. Direct terminal claims and deeper sample forecasts remain conditional on the world. A leading claim with multiple sampled wins and material exposure in the continuing worlds can trigger a bounded representative check. The generic challenge mode remains an experiment. Fully resolved positions retain mate-distance ordering and proof shortcuts.
- The root scheduler gives non-forcing contenders and quiet exploration slots time before processing all forcing alternatives. The incumbent can be replaced in an interrupted layer only when it and a challenger both finished the same depth across their legal worlds. The report records the usable partial depth separately from fully completed depth.
- Continuation planning compares roots at the same depth, orders shared responses without using sampled hidden capture values, checks legality across the public reply branch and propagates deadline exhaustion. An uncompleted plan contributes no score. Pawn race evaluation now withholds credit for a route blocked farther up the file.

## Fixed work

Seven counterbalanced trials on 24 seeded positions compared `b654ac8` with `463e3eb` under the same workload. The two-ply rules traversal visited 17,745 moves and produced identical position, terminal and move-order digests. Depth-two search on the later positions returned the same scores, 2,999 main nodes, 21,086 quiescence nodes, 78 TT hits and 645 stores in each trial.

| Median | Baseline | Computational checkpoint |
| --- | ---: | ---: |
| Rules wall | 420 ms | 353 ms |
| Rules CPU | 344 ms | 328 ms |
| Fixed search wall | 1,573 ms | 1,243 ms |
| Fixed search CPU | 1,235 ms | 1,000 ms |
| Fixed search throughput | 15.3k nodes/s | 19.4k nodes/s |
| Fixed search heap delta before collection | 12.7 MB | 35.4 MB |
| Fixed search heap delta after forced collection | 263 kB | 261 kB |

The pre-collection snapshot grew. It includes transient allocations and depends on GC timing. These trials did not measure peak heap or establish an allocation-rate improvement. An initial check cache and pin fast path returned correct results but performed worse in fixed-work runs and was removed. The larger typed-array board, in-place search, TT rewrite, and more sampled search worlds were deferred because the retained changes already reached the identified hot paths.

## Tactical replay and held-out positions

The referee uses actual powers after the agent commits its move. Loss is net material exposed to an immediate legal reply and a same-square recapture. The nine exported positions use the frozen replay seed. The 11 generated positions use the committed holdout manifest and identical historical beliefs for both policies. The paired games exercise each engine's own belief updates. These are position tests, and wall-time differences in individual runs can change the selected root.

| Position set | Budget | Total reply loss, old → new | Mean full depth, old → new | Mean CPU, old → new | P95 wall, old → new |
| --- | ---: | ---: | ---: | ---: | ---: |
| Exported | 100 ms | 1,430 → 500 cp | 0.11 → 0.33 | 137 → 139 ms | 101 → 103 ms |
| Exported | 450 ms | 1,600 → 900 cp | 0.78 → 0.78 | 319 → 359 ms | 450 → 463 ms |
| Exported | 1,800 ms | 2,000 → 1,070 cp | 1.11 → 1.22 | 1,016 → 1,195 ms | 1,641 → 1,652 ms |
| Held out | 100 ms | 1,500 → 1,250 cp | 0.91 → 1.09 | 91 → 59 ms | 105 → 100 ms |
| Held out | 1,800 ms | 1,250 → 1,250 cp | 1.82 → 2.18 | 1,293 → 861 ms | 1,715 → 1,638 ms |

No positions used the rules-engine fallback. The engine used comparable partial layers in 4, 5 and 6 of the nine exported replays at 100, 450 and 1,800 ms. At 1,800 ms it used partial layers on 9 of 11 held-out positions. Those comparisons are reported separately from the fully completed depth totals.

- The losing `F2–A7` opening capture became a zero-loss move at 100 and 1,800 ms. At 450 ms validation expired and kept the incumbent. The B3–G3 checkmate and E7–H7 proven mate were retained at all three budgets.
- The Queen exposure at 08:49 ply 5 was eliminated at 100 ms. The engine still conceded 570 cp at 450 and 1,800 ms. At 08:54 ply 16 it lost 400 cp at 1,800 ms, matching the baseline. At 09:00 ply 5, the full-budget loss fell from 570 to 100 cp.
- The true power remained feasible in all 960 piece-turn observations. Brier scores moved from 0.458 to 0.445, 0.557 to 0.553 and 0.364 to 0.357 across the three exported games. These observations reuse pieces across turns and do not establish population calibration.

The [fixed-work measurements](investigation-data/production-fixed-work.json), [production replays](investigation-data/production-tactics.json), [baseline replays](investigation-data/production-tactics-baseline.json), [production holdout](investigation-data/production-heldout.json), and [baseline holdout](investigation-data/production-heldout-baseline.json) retain individual observations. The remaining weaknesses include material exposure in some feasible but lightly sampled worlds, shared planning beyond the next public reply, and practical conversion of some winning endgames. A faster fixed-work result alone cannot establish strength in those positions.

## Paired games

Both agents received the same time target, used their own private-side public view, and retained belief particles. Each seed started with identical randomized powers in its color swap. Terminal draws count separately from unfinished games.

| Budget | Completed pairs | New engine W–L–D | Unfinished |
| --- | ---: | ---: | ---: |
| 100 ms | 4 | 4–4–0 | 0 |
| 1,800 ms, initial set | 2 | 1–3–0 | 0 |
| 1,800 ms, follow-up | 1 | 1–0–1 | 2 |
| 1,800 ms, combined | 3 | 2–3–1 | 2 |

The short-budget paired 95% bootstrap interval was 12.5–87.5%. The prevalidation configuration went 5–3 and the final configuration went 4–4 on the same seeds. This is a noisy finite ablation. The gate was retained for the explicit tactical corrections in the replays. The 1,800 ms follow-up won the first game on seed 29 and drew the color swap by insufficient material. The wall cap interrupted seed 137 at 56 plies and kept its color swap from starting. The three completed full-budget pairs scored 41.7%. The observed outcomes provide no evidence of a general strength gain and cannot rule out a strength regression at full budget.

| Budget | Measure | Baseline → upgrade |
| --- | --- | ---: |
| 100 ms | Mean / P50 wall | 98.41 / 100.34 → 98.10 / 100.16 ms |
| 100 ms | P95 / P99 wall | 102.79 / 109.71 → 102.95 / 108.11 ms |
| 100 ms | Mean CPU / full depth | 72.45 ms / 1.43 → 71.35 ms / 1.43 |
| 100 ms | Mean nodes / heap delta | 1,947 / +820 KiB → 2,193 / −672 KiB |
| 1,800 ms, initial set | Mean / P50 wall | 1,610.24 / 1,616.31 → 1,618.57 / 1,612.82 ms |
| 1,800 ms, initial set | P95 / P99 wall | 1,800.77 / 1,845.13 → 1,800.21 / 1,845.09 ms |
| 1,800 ms, initial set | Mean CPU / full depth | 879.62 ms / 2.81 → 913.66 ms / 3.08 |
| 1,800 ms, initial set | Mean nodes / heap delta | 39,988 / −6,245 KiB → 42,848 / +6,535 KiB |
| 1,800 ms, follow-up | Mean / P95 / P99 wall | 1,674.63 / 1,801.43 / 1,845.33 → 1,672.40 / 1,802.52 / 1,845.10 ms |
| 1,800 ms, follow-up | Mean CPU / full depth | 794.39 ms / 3.28 → 817.24 ms / 3.13 |

All three comparisons recorded zero fallback or hard-failure events on both sides. Across 1,800 ms games, the maximum latency was 1,845.38 ms for the baseline and 1,845.18 ms for the upgrade. The later engine source fingerprint differs by an erased TypeScript annotation on the root report mapper. The [short games](investigation-data/production-paired-100.jsonl), [prevalidation ablation](investigation-data/production-paired-100-prevalidation.jsonl), [initial full-budget games](investigation-data/production-paired-1800.jsonl), and [full-budget follow-up](investigation-data/production-paired-1800-followup.jsonl) include individual outcomes and runtime distributions.

## Browser and rules verification

The rules replay reached all three historical checkmates in 260 plies. The test suite covers the resolved 5 → 3 → 1-ply proof, hidden royal swaps, promotions, castling, en passant, and interrupted validation. The production build passed TypeScript and Vite checks.

The Chromium smoke harness retried transient profile-file locks and now surfaces connection timeouts. Chrome in the restricted shell closed its debugging connection before navigation. The same checks passed against the isolated production build in Edge using a temporary headless profile. Normal search, rematches, reload, worker restart, and an injected watchdog stall all preserved the accepted move and reported the expected build or fallback provenance. The [browser smoke output](investigation-data/production-browser-smoke.jsonl) records the user-facing exports.

## Reproduction

Run these commands from `src`. The investigation-data files store case-level decisions and the paired results. Equal time budgets and paired seeds control comparisons, while runtime load can still change timed search outcomes.

```powershell
node --expose-gc ai/fixedEngineWork.mjs 463e3eb 7 b654ac8
node ai/investigateEngine.mjs --experiment=root-policy --policies=production '--cases=08-49-19:5,08-49-19:13,08-49-19:79,08-54-03:4,08-54-03:12,08-54-03:16,08-54-03:36,09-00-17:1,09-00-17:5' --budgets=100,450,1800
node ai/investigateEngine.mjs --experiment=held-out --policies=production --budgets=100,1800
node ai/investigateEngine.mjs --ref=463e3eb --experiment=held-out --policies=legacy --budgets=100,1800
node ai/compareEngines.mjs 463e3eb 100 0 4103,5297,6719,8623 --match-belief-reuse --quality --wall-ms=180000
node ai/compareEngines.mjs 463e3eb 1800 0 6719,8623 --match-belief-reuse --wall-ms=690000
node ai/compareEngines.mjs 463e3eb 1800 0 29,137 --match-belief-reuse --wall-ms=555000
npm --prefix .. test -- --configLoader runner --maxWorkers 2
node ai/verifyWorkerExport.mjs http://127.0.0.1:5188/ normal
node ai/verifyWorkerExport.mjs http://127.0.0.1:5188/ watchdog
node ai/verifyWorkerExport.mjs http://127.0.0.1:5188/ restart
```
