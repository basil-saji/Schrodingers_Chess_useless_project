# Engine investigation from three gameplay exports

Investigated the shipped `single` checkpoint `5c6b414` and compared historical paths in `cdf2354`, `92682ff`, and `dd25ee9`. The changes accompanying this report are diagnostics and research tooling. The decision policy, movement rules, hidden-information contract, and 1,800 ms gameplay target are unchanged.

## 1. Executive summary

- All **260 plies** replayed legally to the three recorded checkmates. The 09:00 game used the immediate safety path for **72 of 73** AI decisions. The older client deliberately calls search with a budget of zero when its worker fails. Stalling that client’s actual browser worker reproduced the legacy zero-search signature. Running the same zero-budget path on the supplied positions reproduced **73 of 73 zero-node rows and 54 of 73 moves**. These are two independent reproductions of the mechanism. The export lacks the information needed to attribute the original incident to a particular worker failure, timeout, request, build, or cache.
- The 08:54 game completed **1,060,137** main plus quiescence nodes, but every turn completed depth 2 and interrupted depth 3. Quiescence accounted for **82.5%** of those nodes. The recorded main-search stage averaged **1,502 ms** of **1,559 ms** end to end. This was genuine search. Being able to finish a whole root layer is the limiting criterion for the reported depth.
- A single hypothetical terminal win can dominate the ordinary positional scores of all remaining worlds. At 08:54 ply 36 it helped select real checkmate. At 09:00 ply 1 the current replay preferred an actual losing capture because two sampled boards reported a terminal win. A simple offline score cap missed the real mate and still did not fix the losing opening capture. The problem is how the bot uses uncertain terminal outcomes, and the cap should stay out of production.
- A bounded threat-directed screening probe caught more dangerous replies than three ordinary samples, with more alerts in positions that were safe in the actual assignment. Spend the next investigation budget on calibrated threat screening, terminal ordering, and root scheduling before rebuilding the board representation.

## 2. Confirmed defects and limitations

| Severity | Evidence | Finding |
|---|---|---|
| High | Browser reproduction, archived source, export replay | The older client’s failure path silently replaced normal search with budget `0`. Its telemetry recorded the replacement pass, so repeated fallback and a configured zero-budget search had the same signature. This is historical behavior. The current client uses labeled worker/error fallbacks and does not repeat the search on the main thread. |
| High | Recorded scores, public-only replay, offline ablation | The fixed `0.72 × average + 0.28 × minimum` mixes million-point sampled mates with centipawn-like scores. A lone positive mate contributes about **240,000** points before other terms. Sampled mate and proven mate have different production labels, but the numeric ranking does not enforce that distinction. |
| High | Exact referee, repeated seeded probes | Plausible high-value attacks go unobserved in some three-world samples. At 08:49 ply 5, a seed can reproduce the old zero-loss estimate even though the actual exchange loses 570 material units. At 09:00 ply 5, the recorded pass already saw a 900-unit downside and still ranked the move first. That case cannot be explained by missing the danger alone. |
| Medium | Source audit, fixture reproduction | Shared-reply planning enforces one common response for each *considered* public observation. Main search still uses an independent continuation in each world. The late planner looks at up to three roots, two replies per world and five shared responses, then applies a bounded adjustment. It cannot remove strategy fusion elsewhere in the tree or undo all large sampled mate scores. |
| Medium | Source, profiling, candidate diagnostics | Root eligibility groups by completed evidence, sampled legality coverage and immediate mate counts. Adaptive shortlisting then allocates only part of the eligible set to the next layer. When a layer is interrupted, completed candidates from it are not comparable with the previous complete layer. Quiet alternatives can be discovered at depth 1 and disappear from the next complete comparison. This is a scheduling tradeoff, with selection risk under tight clocks. |
| Medium | Source, replay | Ahead/behind adjustment affects draw valuation. Ordinary risk aggregation uses the same weights whether winning or losing. A shallow or zero-budget rank can favor captures, checks, or local activation without a plan for quiet conversion. |

Relevant code in [the engine](../game/engine.ts#L1030), [world aggregation](../game/engine.ts#L1064), [shared-reply planning](../game/engine.ts#L1116), [root scheduling](../game/engine.ts#L1208), [worker](ai.worker.ts), and [client request and watchdog](../ui/App.tsx#L105).

## 3. Execution provenance and remaining uncertainty

| Export | Recorded behavior | What the evidence supports |
|---|---|---|
| 08:49:19 | 40 AI decisions, **94,409 main** and **591,173 quiescence** nodes. Completed depths 0/1/2/3/4 appeared 6/9/9/11/5 times. Only ply 79 had zero nodes in both counters. | Old export format. Ordinary search generally ran, including turns where the first whole layer did not finish. Ply 79 is a legitimate zero-main-node proof. |
| 08:54:03 | 18 decisions, **185,389 main** and **874,748 quiescence** nodes. All `PARTIAL_SEARCH`, completed/attempted **2/3**, three worlds per decision. | This format records worker clocks, search interruption and shared planning. There is no evidence of a zero-search fallback in this game. |
| 09:00:17 | 73 AI turns, zero main and Q nodes throughout. 72 safety explanations and one rules-engine fallback. Ply 7 alone generated no recorded roots. | Same table schema as 08:49 and a different execution path from 08:54. The older worker-timeout or worker-error route is sufficient to explain the signature. The historical trigger remains unverified. |

The application exports filenames using UTC. The suffixes alone are not build metadata. An old tab, stale installed assets, independently running bundles, an unusable worker, or a genuinely zero-budget request cannot be separated from these old exports. The archived comparison tests the old client with a deliberately silent worker. It did not manipulate the original browser profile or reconstruct cache state. Of 40 additional legacy sampler seeds at ply 7, none reproduced its zero-candidate condition, though its accepted move was recovered. No specific sampler failure or worker error is attributed to that turn.

Current path in this investigation is public state and beliefs from the controller, absolute soft deadline in the worker request, effective budget computed against the worker’s clock, belief sampling, roots, screening, optional mate solver, main layers, optional shared reply, watchdog and final authority validation. A completed proof or a uniquely legal move can bypass main search. The browser data distinguishes successful worker reports, restarts, and watchdogs with no worker report. The new build metadata identifies actual client and worker source fingerprints, configured and effective budgets, distinct/searched worlds, root exclusion counts, allocated/completed roots per layer, and timing. A watchdog that receives no report identifies the worker build as unobserved. Historical explanations cannot use these new fields retroactively.

## 4. Tactical replay

Replay inputs contain only initial powers known to the AI, public positions and moves, public own-royal check information, retained public deductions and therefore feasible opponent powers. Actual hidden powers are used for legal reconstruction and referee comparisons after a decision. The recorded exports do not have RNG state, posterior particles, or rejected candidates. Rankings, assignments and feasible sets in the raw results are **seeded replays**, never the missing historical candidates.

Material values below use pawn 100, bishop 330 and rook 500. A referee exchange loss is the worst *modeled immediate net exchange*, not the raw value of the first piece captured and not a full-game score.

| Game / ply | Actual line and decision investigation |
|---|---|
| 08:49 / 5 | `H5–H3` exposed the queen. `C8×H3` won it, then `G2×H3` recovered a bishop, for **−570**. The historical safety estimate was zero. Present samples give **0–670**, including 570 under seed 47. `H5–H3` ranked second in the 1,800 ms replay, but its favored `H5–H7` allowed an even larger **900** immediate loss under the actual assignment. `H5–F3` and `H5–E2` have zero referee loss. Their safety in ground truth does not make it legitimate to assume they were safe in every feasible world. |
| 08:49 / 13 | `G1×G6 H7×G6` trades a rook for a pawn, a **400** net material cost. The pawn capture earned 100; the opponent’s next capture cost 500 with no same-square recapture. Screening in all 12 three-world trials saw the 500 reply, as did the historical explanation. The 100 ms replay repeated it, while the 450/900 ms seed chose `A1–E5` and 1,800 ms chose `A1–D4`, each zero immediate referee loss. |
| 08:49 / 79 | `E7–H7` is actual mate in one. The current solver reproduced it at every budget with zero main and Q nodes, separately reporting proof work. |
| 08:54 / 2 and 4 | `H7–F5 F2×F5` loses a bishop. A legal immediate `G7×F5` would recover the attacker, a queen in the actual mapping, for **+570** over the sequence. The documented next AI move was `B7–B6` and left the recapture untaken. After the observed vertical three-square capture, the attacker’s feasible powers are rook or queen. The current replay finds `G7×F5` at **all five budgets**. This distinction explains why a net exchange check can say zero while the game shows a piece loss. |
| 08:54 / 12 | `F6–E4 D2×E4 A8×E4` trades knights for **zero** material loss in the actual line. The three-world forecast spans 0–320 over seeds. The recorded worlds rated the move positively. At 1,800 ms the replay preferred `F6–D7`, also zero immediate referee loss. This is not a confirmed blunder. |
| 08:54 / 16 | `E4–C6 C4×C6 C7×C6` trades bishop for rook, **+170**. Multiple recaptures were legal. The recorded zero exchange-loss estimate is consistent with the actual trade. Some current replays prefer less safe alternatives, so search depth alone is not a useful regression oracle here. |
| 08:54 / 24–26 | The rook went `G5–G6–G5` while the opposing royal moved `G1–G2–G3`. These are different positions, so the reversal alone is not a repetition. Logged evaluation changes from `[448,327,332]` to `[293,686,751]` under different worlds and a changed royal square. The historical intent beyond the scores is unknown. Current ply 24 replay prefers `G5–G1` despite **500** actual immediate risk; ply 26 prefers safer development at 1,800 ms. |
| 08:54 / 36 | `B3×G3` checkmates in the actual game. It is not universally proven across hidden worlds. The observed `[999999,1147,323]` aggregates to **240,443**, overwhelming ordinary evaluations even though the move has eight pawns of sampled downside. The current seed also finds actual mate. An experimental mixed-mate cap picked `G8–H8` instead and missed it at both tested budgets. |
| 09:00 / 1 | `B2–E5 F7×E5` loses a bishop, **330**, without recapture. The archived report estimated zero. The current conditioned probe sees the threat; the normal current seeded run instead prefers `F2×A7`, also losing **330** in actuality. In its sampled worlds this alternate move produces checkmate, king capture and no terminal outcome respectively. A7 is a pawn in the actual game. |
| 09:00 / 5 | `F4–A4 D7×A4` loses the queen, **900**, with no recapture. The historical risk estimate is already 900. `F4–D4` has zero referee loss and wins the present seed’s safety-only ranking. At 1,800 ms that seed prefers `F4–G3`, with **570** of actual modeled downside. The original 900-loss move was only 28th in that replay, so the old selection's other rankings cannot be recovered. |
| 09:00 / 7 | Actual authority has exactly one legal move, `A2–B2`, a royal evasion. The historical fallback played it. Replay recovers it at every budget, although with nonzero ranked candidates under the tested seeds. Zero search on a genuinely forced move is acceptable. |
| 09:00 / 67–140 | One knight traveled `F6–H7` and back **eight times each**. The opposing royal moved and pawn moves interrupted repetition, so movement repetition alone was not threefold. Public beliefs resolve to one opponent world in the sampled late positions. Current search favors pawn progress on several of the same snapshots, including ply 79 at all nonzero budgets and ply 119 at normal budget. It does not choose a direct pawn move in every late snapshot. At ply 141 the recorded pawn promoted to queen and at ply 145 that queen mated. |

The [position replays](investigation-data/position-replays.json), [recapture replay](investigation-data/recapture-replay.json), and [mate-scale experiment](investigation-data/mate-scale.json) include the candidate lists recorded for analysis, generated and screened counts, exact referee reply risks, feasible powers, three-world assignments, and evaluation components. Stored rankings are top four plus the historical move and its full-list rank.

## 5. Profiling and controlled search tests

In the 08:54 export the mean stages were **11.3 ms belief, 3.6 generation, 22.6 screening, 0.08 mate, 1,502.1 main search, 13.1 shared planning and 0.09 application**. Worker setup was **39.4 ms** on the first turn. The cache recorded **12,582 hits and 36,894 stores**. A store count is not a probe count and does not provide a hit-rate denominator.

The same two fixtures at several budgets give different computational shapes. In an instrumented 1,800 ms 08:54 ply 2 replay, root layer completion was **12/12, 19/19, then 6/18**. The resolved 09:00 ply 119 fixture completed six layers under the same normal target. The longer depth in the sparse fixture reflects fewer worlds, fewer moves and different tactical workload. It does not establish better play.

| Measurement | Result |
|---|---|
| Node CPU sampling across the replay suite | Attack probes, generated-move application, and piece simulation led. Quiescence invokes much of that work. Hash-key processing and belief sampling were below the dominant entries in this profile. |
| V8 allocation sampling on opening ply 2 and endgame ply 119 | `pseudo` and `simulatePieces` led sampled allocation, followed by generated-move application and summary edits. The profiler recorded **92** GC events, **246 ms** total and a **14.1 ms** maximum in this sampled run. Sampling byte estimates are cumulative allocation, not live heap or a leak measurement. |
| PVS and aspiration | Both can change work and which root completes. On the two-position ablation, turning either off did not reliably improve the tactical score. Aspiration-off and PVS-off reached an extra layer in one sparse recorded run, but JIT/GC and the time-bound protocol prevent an isolated speed claim. |
| TT and move ordering | TT-off generally explored more endgame work to reach a comparable layer; ordering-off changed the opening decision. Exact repetition trails in the TT key avoid aliasing different draw histories but limit sharing. A bounded cache is warranted. Replacing the key or changing bound semantics is not justified by this profile. |
| Quiescence, extensions and evaluation | Quiet checking is selectively enabled already. Disabling it reduced Q work in one endgame at 1,800 ms without changing the immediate referee loss. Disabling tactical extensions or replacing fast leaves with full evaluation changed some moves, with no measured quality gain across the fixed pair. No LMR or null-move experiment was conducted because those production techniques are absent. |
| Copies and deadline grace | Enabling per-child transcript copies changed throughput in the endgame without a demonstrated quality benefit. The worker smoke and timed replay establish correct grace telemetry. The two-fixture comparison establishes neither a playing-strength gain nor a latency gain from grace. No full mutable-board rewrite was performed. |

The [CPU/heap profile](investigation-data/allocation-profile.json) contains CPU ticks, wall time, search stage times, allocations and GC. The [search ablations](investigation-data/ablations.json) hold the 450 and 1,800 ms trials. Wall budgets, not a fixed work count, control these runs. Sampling overhead and competing system activity can change completed layers. No individual ablation result should be promoted to a production rule on this sample.

## 6. Hidden-information reasoning

A common **25 ms ceiling** was applied per policy and historical move with four seeds on 19 positions. The referee threshold was actual immediate net risk of at least **300**. There were 16 risk-positive trials counting repeats. A reference disagreement is a warning in a different plausible assignment, not a logically false alarm.

| Policy | Detected / 16 | Missed | Additional referee disagreements / 60 | Mean wall time |
|---|---:|---:|---:|---:|
| Up to three distinct ordinary samples | 14 | 2 | 10 | 1.88 ms |
| Broader ordinary screening | 15 | 1 | 18 | 4.81 ms |
| Adaptive, more samples for major pieces or an observed threat | 15 | 1 | 15 | 3.93 ms |
| Threat-directed, pin one plausible attacker power and find a joint world | 16 | 0 | 21 | 4.80 ms |

These are fixed-move screening experiments. They do not show that adding worlds to full search improves the selected move. Threat-directed constraints came from public geometry and plausible powers and were checked through joint sampling and move legality. The method did not exhaustively prove all compatible assignments.

The actual power survived in all **960** piece-turn candidate checks. Brier scores for 08:49, 08:54 and 09:00 were **0.458, 0.557 and 0.364** versus inventory priors **0.699, 0.654 and 0.641**. The same surviving pieces are measured repeatedly and these three games are not a representative calibration cohort. On many unresolved snapshots, reusing one particle lowered the number of distinct assignments across 12 samples of three from **36 to 25**. This is expected overlap from retention, and enough reason to separate retained probability mass from independent threat coverage in future tests. The [bounded-screening data](investigation-data/screening.json) contains the full observations.

## 7. Evaluation and strategic weaknesses

The fast evaluation combines incremental material and piece-square values with selective king, hanging-piece, promotion and draw terms. Full evaluation adds mobility, pressure and infiltration. Several features respond to the same attacked-piece geometry. The profile identifies where full features are expensive, but no evidence here supports independently tuning each coefficient. The inclusion of a cheap pawn-progress gradient does not guarantee a coherent promotion route when the worker never searches.

Poisoned captures need joint checks across attacker identity, king safety and follow-up legality. A correct independent-world alpha-beta score can reward a line that depends on hidden information later. The limited shared continuation helps when it covers the relevant observation, but its opponent reply shortlist can also omit disciplined defensive resources. A stronger future design should report the posterior-weighted probability of loss, plausible terminal threats, and confidence separately. A low-confidence catastrophe should trigger investigation, while a resolved mate proof should remain decisive.

## 8. Paired strength runs and limits

The fixture probes and benchmark use separate full-information referee scoring. Both sides in the regular paired matches receive their own public views; actual powers are never passed into those search requests. Openings used the same randomized assignments for each color swap and fixed sampler seeds. Wall timing can still change the path.

| Baseline | Budget | Finished outcomes for current engine | Paired score and bootstrap 95% interval | Avoidable immediate exposures, baseline → current |
|---|---:|---|---|---|
| `92682ff` | 35 ms | 6 wins, 2 losses | 75.0%, 50.0–100.0% | 6.27% → 3.49% |
| `cdf2354` | 35 ms | 4 wins, 3 losses, 1 actual threefold draw | 56.3%, 31.3–87.5% | 7.12% → 4.39% |
| `92682ff` | 1,800 ms | Both games unfinished at the 8-ply cap | No strength estimate | Not scored in this run |

Intervals are resampled at the pair level; only four pairs per short run makes them coarse. The underlying policy of `5c6b414` was not changed by this investigation. These results compare that implementation with older checkpoints, not a claimed benefit from logging. The short-run data is encouraging but not conclusive. The 1,800 ms smoke averaged **1,525 → 1,558 ms** and completed **1.75 → 1.88** mean depth on the baseline/current sides. Both sides had zero fallbacks in those paired runs. This is a latency test, not equal-budget full-game evidence. See [full short games](investigation-data/paired-short.jsonl) and [normal-budget smoke](investigation-data/paired-normal.jsonl).

## 9. Prioritized follow-up for approval

| Priority | Change | Estimated implementation effort | Runtime cost | Expected benefit and release test |
|---|---|---:|---|---|
| P0 | Separate resolved terminal proofs from posterior-weighted sampled outcomes. Compare policies that preserve credible real mating chances without rewarding a single speculative capture. | 2–4 engineer-days | Low arithmetic cost, moderate validation | High. A/B 08:54 ply 36 and 09:00 ply 1 together, require both retention of actual mate and reduced losing captures on a wider frozen suite. The tested blanket cap failed this gate. |
| P1 | Screen unresolved major-piece threats with inexpensive conditioned assignments and a reserved time slice, then deepen representative worlds. Keep risk frequency and plausible worst case distinct. | 3–6 days | Prototype added roughly 2–3 ms mean versus three-sample screening | High for material protection. Validate recall, additional alerts, actual tactical loss and p99 at equal total budget. Avoid unconditional vetoes on a single artificial world. |
| P1 | Improve the next-layer schedule using stable leaders, stalled alternatives and explicit bounds across comparable roots. Compare against the existing exploration and grace policy. | 3–5 days | Same target with fewer abandoned comparisons as the goal | High for usable depth, uncertain playing strength. Require quiet-defense coverage and equal-budget paired outcomes before changing default scheduling. |
| P2 | Reduce allocations in generated moves and attack candidates. Prototype a numeric scratch buffer behind the rules tests before considering full make/unmake. | 3–6 days for a prototype | Target lower CPU and GC with no rule drift | Moderate. Require exact variant perft and repetition, fixed-work CPU/heap improvement, and at least neutral tactical accuracy. |
| P2 | Extend consistent shared responses to more relevant observation branches, and test retention diversity. | 5–10 days | Could be significant | Potentially high, unresolved. Test against identical public observations with swapped hidden powers, adversarial replies and posterior coverage tests. |
| P3 | Tune positional and phase weights for coordination, pawn races and conversion, after fixing risk semantics. | 5–10 days plus larger runs | Low if the evaluator stays tiered | Uncertain until validated. Use independent position outcomes, held-out seeds and full 1,800 ms paired games. |

No production changes to scoring, world counts, fallback policy, the move generator, or game rules are included for approval here.

## 10. Reproduction

Run from the repository root. The [fixture JSON](investigation-fixtures.json) contains the chess mapping, move transcript and relevant telemetry extracted from the supplied exports. It has no local file paths or player names. It can be regenerated with `--import-exports` followed by the three Markdown paths. Node 22+ and the repository’s TypeScript dependency suffice for the replay and paired tests.

```powershell
node src/ai/investigateEngine.mjs --experiment=verify
node src/ai/investigateEngine.mjs --experiment=zero --out=src/ai/investigation-data/zero-replay.json
node src/ai/investigateEngine.mjs --cpu-profile --out=src/ai/investigation-data/position-replays.json
node src/ai/investigateEngine.mjs '--cases=08-54-03:2,09-00-17:119' --experiment=ablation --budgets=450,1800
node src/ai/investigateEngine.mjs --experiment=screening --repeats=4
node src/ai/investigateEngine.mjs '--cases=09-00-17:1,08-54-03:36' --experiment=mate-scale --budgets=450,1800
node src/ai/compareEngines.mjs 92682ff,cdf2354 35 0 8,29,137,282 --quality --wall-ms=75000 --resume=engine-ledger.jsonl
node src/ai/compareEngines.mjs 92682ff 1800 0 8,29,137,282 --workers=1 --wall-ms=600000 --resume=normal-ledger.jsonl
node src/ai/verifyWorkerExport.mjs http://127.0.0.1:5174/ normal
```

Use `watchdog` or `restart` to inject temporary worker stalls in the smoke tool. To reproduce the legacy scenario, serve an archive of `cdf2354` and pass its URL plus `legacy-watchdog`. The smoke tool runs a synthetic local game in a clean Chrome profile. Supported overrides are `CHROME_PATH` and `CHROME_NO_SANDBOX=1` for a restricted headless host. The benchmark defaults to one worker to avoid CPU interference. `--resume` saves terminal games and replays unfinished ones. Record browser, host load and runtime version when comparing timings.
