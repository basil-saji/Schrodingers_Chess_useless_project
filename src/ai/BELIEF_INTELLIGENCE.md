# Hidden-information intelligence

## Public inputs and persistent memory

The rules engine remains the referee. `toPublicState(game, observer)` sends the public roster and move transcript, the observer’s own powers and castling rights, and the checks announced to that observer. The initial roster contains piece IDs, visual identities, and starting squares. Opponent powers, opponent castling rights, and the referee’s repetition ledger stay out of the AI view.

`createBeliefs` and `updateBeliefs` maintain opponent memory by original ID. The controller updates it after each accepted move, including captures made by the AI itself. Move indices refer to the public transcript. Each record tracks original-power constraints, current square or capture ply, and promotion. An observed promotion fixes the original power to Pawn and the current power to the chosen power. A captured piece stays in the original inventory for all subsequent calculations.

Movement and occupancy narrow masks. Public castling, en passant, double advances, and promotion provide direct evidence. A check announcement adds a constraint that at least one of the candidate attackers had a checking power. The absence of check eliminates those powers individually, as does completing a legal move with one’s own royal safe. The opponent’s completed move also rules out a royal on squares still under attack by the observer’s known pieces. Declining an attractive capture does not change production probabilities.

Replaying a serialized public transcript with its original roster and check history reconstructs the model. Duplicate turn updates are ignored. On a contradiction, the controller rebuilds from the public record and marks recovery. If the recorded facts remain contradictory, the engine emits no trusted hypothetical worlds and uses the existing rules-checked fallback. Records created before historical check and double-advance metadata can only reconstruct the evidence they contain. The synthetic-position compatibility path still supports truncated legacy rosters and their original sampler. The bulk generator lives on `single-test`. This branch validates headless comparisons through `compareEngines.mjs`.

## Probability and search interfaces

`inferAssignments` in [jointBelief.ts](jointBelief.ts) computes completion counts and marginals. The state is an encoded vector of remaining inventory and a bitset of unresolved check clauses. The vector has at most **972** values for the standard inventory. A backward count gives the number of completions. Forward prefix counts give marginal numerators by multiplying by the corresponding suffix counts. For example, confirming one Knight leaves a Knight probability of **1/15** for every otherwise unconstrained piece. Confirming the second reduces that probability to zero. Two initially unobserved pieces have a **2/16** chance that either is the single original King.

`sampledWorlds` draws original assignments in proportion to conditional completion counts, then converts a promotion to its current power and removes captured pieces from the searchable board. Representative samples are independent, equal-weight draws with replacement. Repeated draws retain their frequency in the root outcome forecast, while search can reuse duplicate position work. A depth search backend can consume the resulting resolved `GameState` objects. It does not need ownership of transcript, constraints, or probabilities.

`inspectPublicThreats` finds possible attackers from public geometry and marginal support. The union of geometric threats is computed by subtracting the number of assignments with no threat from the total. Important root moves can receive targeted tests using the rules engine to establish legal captures and recapture loss. The search uses marginal support when ordering work and a discounted estimate of incremental loss when ranking close candidates. For two verified threats, the estimate uses their joint union when available. Targeted worlds are excluded from representative outcome frequencies. The existing resolved-position mate proof remains the authority for a proven mate, and the 5 → 3 → 1 regression still applies.

Exact inference covers the constraints modeled above. The relational solver has an 8,000-state cap. At the cap, diagnostics label the marginals as a factorized proposal. Representative worlds from that proposal are rejected unless they satisfy the recorded check clauses and current legality checks. Exact threat queries have a separate 2,500-state cap. Geometric probability is an upper bound on executable capture probability. The exchange estimate uses at most two targeted probes per root and is approximate even when the power-event probability is exact. Past legality that cannot be reconstructed from the saved public observations is outside the model.

## Validation

From `src`, run the test suite, fixed-work check, the Queen-loss replay, and the bounded color-swapped comparison.

```powershell
npm --prefix .. test -- --configLoader runner --maxWorkers 2
node --expose-gc ai/fixedEngineWork.mjs 3dbb533 3
node ai/replayBeliefUpgrade.mjs <self-play-markdown-path> 3dbb533 1800
node ai/compareEngines.mjs 3dbb533 1800 8 29 --match-belief-reuse --quality --wall-ms=75000
node ai/verifyWorkerExport.mjs http://127.0.0.1:5173/ belief-continuity
```

Use an existing export containing Games 14 and 16 for the replay. For the browser check, serve the app locally and set `CHROME_PATH` when using a browser other than the harness default. The check verifies two successive private requests to the same worker and two export snapshots. The `watchdog` and `restart` modes cover the existing cancellation and fallback paths.

The fixed-work check compared 17,745 rules moves and the same depth-two search workload with the baseline. The rules digest, search scores, 2,986 main nodes, and 20,935 quiescence nodes matched. Three trials measured median search wall times of 1,007 and 1,056 ms respectively. The smoke benchmarks are sensitive to machine load and allocation timing. The capped games provide no playing-strength score.

The 1,800 ms replay used the complete public transcript at each decision. The referee evaluated the selected move against the exported ground truth afterward.

| Game and decision ply | Logged attacker power and posterior marginal | Baseline immediate net loss | Upgrade immediate net loss |
| --- | --- | ---: | ---: |
| 14, ply 7 | Rook, 15.26% | 400 cp | 0 cp |
| 14, ply 14 | Rook, 7.04% | 0 cp | 0 cp |
| 16, ply 6 | Queen, 7.32% | 900 cp | 0 cp |
| 16, ply 9 | Rook, 4.70% | 900 cp | 170 cp |

The four replay decisions completed depth two on both versions. Mean search wall time was 1,518 ms on the baseline and 1,573 ms on the upgrade. The upgrade spent 0.03–0.30 ms computing completion counts and 1.0–18.1 ms screening threats on these inputs. The eight-ply color-swapped pair recorded 1,591 → 1,540 ms mean move time and 2.13 mean completed depth on both versions, with no fallbacks or hard failures. Both games stopped at the cap. Observed per-search heap deltas varied with garbage collection. Three fixed-work trials showed median retained heap after forced collection of about 251 KiB on the baseline and 262 KiB on the upgrade. These measurements do not establish a memory improvement.
