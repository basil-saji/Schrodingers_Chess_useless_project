# Uncertainty-aware root ranking experiment

The starting policy is the one shipped in `7255abf`. These experiments use the [existing investigation](ENGINE_INVESTIGATION.md), its public-only replay path, and the [frozen holdout manifest](root-policy-holdout.json). The default browser worker has no experimental policy enabled.

## Decision policy

Each tested method uses the same rules engine, global inventory constraints and public observations. An independent referee gets the actual hidden powers only for reconstruction and scoring after each decision. The fixture engine never feeds them into the search.

The experimental methods classify hypothetical wins and losses before combining worlds. An ordinary score \(c\) maps to open-position utility \(1/2 + \arctan(c/900)/\pi\), with the queen value as its scale. The transform is a preference model and has not been calibrated to empirical win probabilities. A sampled win or loss contributes 1 or 0 match points. An immediate sampled draw contributes ½. Search-reported mate-distance scores are converted before any cross-world aggregation, including shared-response planning. Deeper draws continue to use search's positional draw score because its scalar return does not carry a draw tag. A resolved mate from the existing exhaustive proof solver bypasses the experimental ranking.

| Policy | Rank rule |
|---|---|
| Legacy | Original 72% mean and 28% worst sampled score. Retained as the control and current default. |
| Expected | Mean match-point utility across distinct evaluated assignments. Duplicate particles are not independent observations. |
| Posterior | Expected points with two pseudo-observations anchored to continuation utility when powers are unresolved. These regularize conditional terminal mass without imposing the same penalty on every move. |
| Downside | Posterior mean minus one descriptive standard error across assignments. This compares uncertainty on the same scale as utility. It is not a calibrated confidence bound because samples can be correlated. |

In the experimental paths a sampled immediate defeat is part of the forecast, not a categorical veto. Sampled legality and incomplete evidence are still handled separately. The threat-directed ablation reserves up to 18 ms inside the same budget, then tests up to two public-feasible attack hypotheses per leading move. These are stress cases, not probability samples. New evidence can reduce the rank by the utility impact of one additional adverse observation, with no unconditional veto. Interrupted probes add no score. The separate proof path and normal grace allowance are unchanged.

## Reproduction

```powershell
node src/ai/investigateEngine.mjs --experiment=root-policy '--cases=08-49-19:5,08-49-19:13,08-49-19:79,08-54-03:2,08-54-03:4,08-54-03:12,08-54-03:16,08-54-03:36,09-00-17:1' --budgets=100,450,1800 --out=src/ai/investigation-data/root-policy-development.json
node src/ai/investigateEngine.mjs --experiment=held-out --policies=legacy,expected-threat,downside,downside-threat --budgets=100,450,1800 --out=src/ai/investigation-data/root-policy-holdout.json
```

The development cases include the original mate and opening counterexample, a documented queen exposure, an undefended rook exchange, a real recapture opportunity, two compensated exchanges, and a forced mate. The held-out positions use predetermined seeds and lengths and the frozen rules from the previous commit. The holdout does not select surviving positions by how a policy played them. Random assignments and sampler seeds are fixed, while time-bounded root completion can still vary with runtime load.

The referee checks every immediate reply and legal same-square recaptures. It charges material loss net of the original gain and records immediate opposing mates separately. This flags concrete short losses without pretending to rule out long-term compensation.

## Development results

There were nine positions at each of the three budgets. The game mappings used for referee calls were never passed to search. At 08:54 ply 36 sampled support for B3–G3 remains distinct from an exhaustive proof. At 09:00 ply 1 F2×A7 is a bishop-for-pawn loss of 230 after the best immediate reply. The original exported B2–E5 was also losing, for 330; the experiment specifically tracks the current legacy root's speculative-mate substitute.

| Policy | B3–G3 mate at 100 / 450 / 1,800 ms | 09:00 ply 1 at all three budgets | Avoidable immediate exposures out of 27 | Mean net loss at 1,800 ms |
|---|---|---|---:|---:|
| Legacy | Yes / yes / yes | F2×A7, −230 | 6 | 133 |
| Expected | No / no / no | F2×A7, −230 | 7 | 159 |
| Posterior | No / no / no | F2×A7, −230 | 5 | 133 |
| Downside | No / no / no | B2×G7, no immediate net loss | 4 | 89 |
| Expected + threat screening | Yes / yes / yes | F2×A7, −230 | 6 | 133 |
| Posterior + threat screening | No / no / no | F2×A7, −230 | 6 | 159 |
| Downside + threat screening | No / no / no | B2×G7, no immediate net loss | 4 | 89 |

An exposure in this table requires a safe legal alternative and at least 300 material units of net immediate loss or an opposing mate in one. That threshold deliberately does not count every losing trade. The 230-unit opening loss is evaluated separately in the release gate.

- All methods chose the actual G7×F5 recapture at 08:54 ply 4 at every budget. In the recorded game that recapture would have recovered the queen that had just taken the bishop. At ply 12 all four methods taken to the holdout chose quiet F6–D7 at 1,800 ms with no immediate net loss. The historical equal knight trade remains sound under the exchange referee.
- At 08:54 ply 16 the historical bishop-for-rook trade was profitable. Legacy and expected with screening instead chose E8×C6 at 1,800 ms, which allows a 400-unit immediate loss. Downside chose C7×C4, and downside with screening chose E4×H1. Neither selected move had immediate net loss under the referee.
- No experimental method found a safe queen retreat at 08:49 ply 5 under the recorded test seed. Most switched to H5×H7 and allowed an 800-unit net loss. At ply 13 all methods avoided the original undefended rook exchange under the normal budget. The independent referee still values the compensated historical exchanges rather than classifying them from the first capture alone.
- All methods retained the resolved E7–H7 proof at 08:49 ply 79 at all budgets. That shortcut used separate mate-solver counters. The engine test also exercises the resolved 5 → 3 → 1 sequence with the downside policy enabled.

The [development results](investigation-data/root-policy-development.json) include selected and alternate moves, feasible powers, representative sampled assignments, structured terminal and positional evidence, referee replies and completed/allocated root layers per budget.

## Held-out results and computational cost

Eleven of twelve prespecified seeded positions were playable. Seed 16553 reached a terminal position during fixture generation and was excluded for every method. No playable holdout position offered the mover mate in one, so this holdout quantifies immediate exposure and cost rather than generalizing mate retention. All four tested methods allowed the same aggregate loss at each budget and had one avoidable exposure out of eleven per budget. Mean net loss was 136 at 100 ms and 114 at both higher budgets for all four. No decision fell back.

| Policy | Mean wall time at 100 / 450 / 1,800 ms | Wall P95 at 1,800 ms | Mean CPU at 1,800 ms | Mean completed depth at 1,800 ms | Mean heap delta at 1,800 ms |
|---|---|---:|---:|---:|---:|
| Legacy | 94 / 371 / 1,408 ms | 1,678 ms | 778 ms | 2.00 | −4.49 MiB |
| Expected + threat screening | 89 / 376 / 1,405 ms | 1,625 ms | 889 ms | 2.18 | +7.70 MiB |
| Downside | 97 / 379 / 1,405 ms | 1,636 ms | 815 ms | 2.18 | −0.16 MiB |
| Downside + threat screening | 90 / 380 / 1,406 ms | 1,626 ms | 740 ms | 2.18 | +5.01 MiB |

P95 at eleven positions is effectively a maximum. CPU is process time and heap delta is an allocation/GC-sensitive snapshot, not retained memory or peak heap. At the normal budget the mate-preserving candidate used more CPU on these positions with the same observed referee outcomes. A small change in mean completed layers is not strength evidence. See the [frozen holdout run](investigation-data/root-policy-holdout.json).

## Paired playing-strength evidence

Expected points with threat screening was selected for paired testing because it retained the genuine mate at all three development budgets. At 100 ms it won **7–1** against the legacy policy from `7255abf` in four complete color-swapped pairs on separately frozen seeds. All eight games ended in checkmate. There were no draws or unfinished games. The paired point estimate was **87.5%**, with a **62.5–100%** percentile bootstrap interval across the four pairs. Four paired starting assignments are too few to establish a general strength gain, and no normal-budget full-game comparison was performed.

Across these games the candidate changed mean wall time from **98.3 to 95.7 ms** and P99 from **111.8 to 120.2 ms**. Mean CPU went from **56.9 to 55.5 ms**. No fallback or hard failure was recorded by either side. The candidate therefore offers a promising short-budget result alongside a worse latency tail and the unresolved tactical release gate. See the [paired-game results](investigation-data/root-policy-paired.jsonl).

```powershell
node src/ai/compareEngines.mjs 7255abf 100 0 509,617,1009,2081 --root-policy=expected --threat-directed --wall-ms=110000 --resume=root-policy-ledger.jsonl
```

## Recommendation

Keep the legacy policy enabled and retain the three alternatives as internal experiments. The best mate-preserving option did not reduce the critical opening loss, while the two options that stopped that loss missed the genuine sampled mate at every budget. The frozen holdout showed no net tactical improvement. The short-budget paired result is worth following up, but does not clear the specified tactical requirement.

The next targeted experiment should corroborate promising terminal claims against additional inventory-consistent royal assignments before treating them as worth a sacrifice. Test witnesses both for and against the claim, count agreement separately from directed stress cases, and reserve enough time to keep the best completed incumbent. The existing decisive fixtures should remain a joint release gate.
