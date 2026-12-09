# Speculative terminal validation

**Recommendation: keep legacy as the production default.** Both validators turned a losing opening capture into a safe choice across the three budgets, but missed the real B3–G3 mate too often. Neither fixed the Queen exposure. The opt-in code remains available for controlled experiments.

## What was tested

| Policy | Root decision after the existing search |
| --- | --- |
| Legacy | The production baseline from `9ab4f27`. |
| Expected + threat | Existing bounded outcome utility plus directed exchange-risk screening. |
| Representative | Applies the expected + threat baseline, then rechecks up to four same-depth, same-coverage leaders with up to three additional representative assignments. A correction uses immediate or three-ply sampled wins and newly observed exchange downside. |
| Challenge | Adds inventory-feasible alternative royals and pieces that could capture the mover on its destination. A failed terminal claim or additional exposure in a challenge can trigger two more representative assignments. Challenge outcomes contribute zero probability weight. |

The validator uses only `PublicState`, public movement constraints, the engine's remaining-power sampler, and root search evidence. It deduplicates assignments across root and validation worlds. Both methods use the same first representative batch when their initial root worlds match. Challenge sampling has its own random stream. The samples estimate support under the engine's current belief model. They have no calibration guarantee. An illegal intent remains explicit, and incomplete or insufficiently diverse validation leaves the incoming ordering intact.

For each verified horizon, the adjustment is the change in sampled win frequency, conditional on legality, multiplied by the difference between a win and the candidate's ordinary positional utility. A separate exchange adjustment averages any new reply downside beyond the pilot's recorded worst loss. A sampled opponent mate reply has loss utility zero. Existing deeper search scores are retained. Raw mate-score magnitudes never enter the correction.

The initial search reserves at most 16 ms at a 100 ms budget and 24 ms at 450 or 1,800 ms when screening finds a terminal, capture, or major exchange-risk candidate. The extra probes target comparable leaders. New probes stop at the earlier of the end of this slice and the soft deadline. The existing grace still applies to already-started root search. A single rules call can run across the deadline, in which case the staged ordering is discarded. The resolved 5 → 3 → 1-ply proof still bypasses validation and is tested with the flag enabled. Longer sampled mate forecasts are outside the verifier's short proof horizon.

## Outcome on exported positions

Three deterministic sampler seeds were run at each budget. An independent referee used the actual assignment after selecting the move. Its loss measures net material after a legal immediate reply and an optional same-square recapture. This measure counts exposed material, so it should be read alongside the actual terminal result and the alternative replies.

| Policy | 08:54 ply 36 mate at 100 / 450 / 1,800 ms | 09:00 ply 1 safe at 100 / 450 / 1,800 ms | 08:49 ply 5 safe at 100 / 450 / 1,800 ms |
| --- | ---: | ---: | ---: |
| Legacy | 3/3 · 3/3 · 3/3 | 1/3 · 1/3 · 1/3 | 0/3 · 1/3 · 1/3 |
| Expected + threat | 2/3 · 3/3 · 3/3 | 2/3 · 1/3 · 2/3 | 1/3 · 1/3 · 1/3 |
| Representative | 1/3 · 1/3 · 1/3 | 3/3 · 3/3 · 3/3 | 1/3 · 1/3 · 1/3 |
| Challenge | 2/3 · 2/3 · 2/3 | 3/3 · 3/3 · 3/3 | 1/3 · 1/3 · 1/3 |

- **08:54 ply 36.** B3–G3 is actual checkmate. Plausible worlds on other royal placements or with an available defender gave legal continuations. Overall, the validator discounted too many genuine wins. A representative counterexample is legitimate evidence against generalizing the sampled mate, even when the particular game's actual assignment is the one that permits it.
- **09:00 ply 1.** F2–A7 is a 230-centipawn net exposure. In the pilot it won in worlds with either a king capture or a checkmate; the real A7 unit was a pawn. The representative correction often moved the decision to B2–G7, which had zero loss under the referee's tactical horizon. B2–G7 still had sampled immediate terminal support in some runs. Reducing a material blunder and eliminating a false terminal prediction are separate outcomes.
- **08:49 ply 5.** Most runs chose H5–H7 and exposed 800 centipawns even when the validator knew a Queen could be lost. The extra worlds largely corroborated an already-observed loss, so the incremental correction usually did little. Another seed found H5–H4, which the referee rated safe. This is an example of a ranking and candidate problem that extra hidden assignments alone cannot fix.

## Held-out positions

The frozen generator at `9ab4f27` rolls out legal randomized positions from 16 disjoint seeds. The manifest fixes the cohort and side to move per seed. Corpus selection uses a separate referee to label real immediate wins and to check whether a sampled false claim is a legal intent in the actual game. The decision calls receive only the corresponding public view and beliefs. Five seeds yielded matching positions within 140 plies, with three real terminals and two false opportunities. Eleven nonmatching seeds are retained in the raw output. The corpus is an enriched challenge set, so its terminal frequency does not estimate production prevalence.

| Budget | Policy | Real mates | False immediate selections | Mean reply loss (cp) | Mean completed depth | Mean CPU (ms) | Mean heap delta (KiB) | P95 / P99 wall (ms) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | Legacy | 3/3 | 1 | 0 | 0.4 | 50 | +2,853 | 101 / 101 |
| 100 | Expected + threat | 3/3 | 1 | 0 | 0.4 | 53 | −1,887 | 101 / 101 |
| 100 | Representative | 3/3 | 1 | 0 | 0.4 | 63 | +330 | 107 / 107 |
| 100 | Challenge | 3/3 | 1 | 0 | 0.4 | 37 | −1,700 | 100 / 100 |
| 450 | Legacy | 3/3 | 0 | 0 | 1.6 | 213 | +3,243 | 450 / 450 |
| 450 | Expected + threat | 3/3 | 2 | 44 | 1.0 | 253 | +3,636 | 453 / 453 |
| 450 | Representative | 3/3 | 0 | 0 | 1.0 | 260 | +1,208 | 450 / 450 |
| 450 | Challenge | 3/3 | 0 | 0 | 0.8 | 263 | +21 | 450 / 450 |
| 1,800 | Legacy | 3/3 | 0 | 0 | 2.0 | 703 | +8,982 | 1,800 / 1,800 |
| 1,800 | Expected + threat | 3/3 | 1 | 44 | 1.6 | 610 | −2,689 | 1,800 / 1,800 |
| 1,800 | Representative | 3/3 | 1 | 44 | 1.6 | 596 | +7,869 | 1,800 / 1,800 |
| 1,800 | Challenge | 3/3 | 1 | 44 | 1.6 | 659 | +2,598 | 1,800 / 1,800 |

All variants found B8–C6, D7–A7 and G3–G4 on the three real terminal positions at every budget. On seed 17851 at 450 ms, challenge changed H4–F5 to C1–C4, avoiding a 220 cp loss. The representative variant also played C1–C4 there, retaining its incoming incumbent. At 1,800 ms both methods retained the losing H4–F5. On seed 10613, B2–B8 was a false claim with no immediate material loss. Too few new distinct assignments left the incumbent in place. Neither validator produced a stable held-out gain over legacy. There were zero rules-engine fallbacks across all development and held-out decisions. The largest experimental wall-time overrun on the held-out set was 7.12 ms at a 100 ms budget. The development maxima and completed root layers are in the raw output and summary script.

## Paired games at 100 ms

Each opponent played four full color-swapped pairs with identical randomized starting assignments. No games were unfinished. Against legacy, the comparison bundles the validator with the existing expected + threat policy and the benchmark's current-side belief reuse. The expected + threat control enables the same belief reuse for both sides, isolating the validator. Its three actual draws were by threefold repetition. The paired bootstrap intervals are wide with four independent seeds.

| Opponent | Challenge W–L–D | Score and paired 95% interval |
| --- | ---: | ---: |
| Legacy | 6–2–0 | 75%, 50–100% |
| Expected + threat | 3–2–3 | 56%, 38–75% |

| Match | Policy | Mean latency | P50 | P95 | P99 | Maximum | Mean CPU | Mean heap delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Legacy control | Legacy | 100.40 ms | 100.40 ms | 107.54 ms | 127.41 ms | 235.90 ms | 55.04 ms | +598 KiB |
| Legacy control | Challenge | 90.07 ms | 89.19 ms | 102.35 ms | 123.68 ms | 243.00 ms | 51.66 ms | −361 KiB |
| Expected + threat control | Expected + threat | 96.75 ms | 98.83 ms | 107.47 ms | 127.64 ms | 132.43 ms | 72.92 ms | +398 KiB |
| Expected + threat control | Challenge | 95.16 ms | 100.15 ms | 107.92 ms | 117.78 ms | 139.81 ms | 75.21 ms | −678 KiB |

The direct Node benchmark includes move application and has no browser watchdog. It flagged one move exceeding its 215 ms hard threshold for each side in the legacy match and zero in the controlled match. No moves used the rules-engine fallback. The controlled match gives no reliable strength gain and does not demonstrate lower CPU use. The isolated Node outliers also prevent a worst-case latency claim.

Full 1,800 ms self-play was deferred after both methods failed the exported mate-retention check. A better follow-up is to verify representative *conditional continuations* in worlds where the mate fails and compare them against a quiet defense at the same depth. This would distinguish a good mating try with a sound continuation from a capture whose value disappears with the guessed royal. The Queen fixture also calls for testing candidate inclusion and compensation before spending more on sampling.

## Reproduction

Commands run from `src`. The committed raw JSON includes moves, public feasible powers, root worlds, root layers, per-candidate terminal and exchange observations, CPU time, heap deltas and validation outcomes. Heap deltas are process snapshots affected by garbage collection. They do not measure peak heap or total allocation. Latency percentiles for small samples are descriptive.

```powershell
node ai/investigateEngine.mjs --experiment=terminal-validation '--cases=08-54-03:36,09-00-17:1,08-49-19:5' --budgets=100,450,1800 --repeats=3 --out=ai/investigation-data/terminal-validation-development.json
node ai/investigateEngine.mjs --experiment=terminal-holdout --budgets=100,450,1800 --out=ai/investigation-data/terminal-validation-holdout.json
node ai/summarizeTerminalValidation.mjs
node ai/compareEngines.mjs 9ab4f27 100 0 4103,5297,6719,8623 --root-policy=expected --threat-directed --terminal-validation=challenge --wall-ms=180000
node ai/compareEngines.mjs 9ab4f27 100 0 4103,5297,6719,8623 --root-policy=expected --threat-directed --terminal-validation=challenge --baseline-expected-threat --wall-ms=180000
npm --prefix .. test -- --configLoader runner
```
