# Tactical verification experiment

This is the original three-world experiment. See [the production search report](PRODUCTION-SEARCH.md) for the current default and combined benchmark.

The experiment runs after the normal cross-world search. It checks up to three competitive candidates with a shared 45 ms allowance inside the existing 1,800 ms decision deadline. It uses the existing public geometry and royal-safety model, inventory constraints, public observations and pinned Fairy worker. It sends no extra UCI searches, gives the directed worlds no representative weight, and leaves concealment independent.

- A suspected capture must pass the referee in a compatible hypothetical position. The verifier discounts material loss by an available legal recapture and compares the loss with the immediate replies already available in the representative worlds. It can also find an immediate opposing win.
- A directed witness establishes feasibility. Its constrained literal probability is an upper bound on the probability that the reply is legal, since the other hidden powers can affect legality. The adjustment is capped, takes the largest supported downside across correlated witnesses, and avoids adding the existing root-illegality penalty again. A rare defense can lower confidence without automatically unseating the move.
- The export distinguishes sampled mate forecasts, consensus among the representative scores, and immediate wins verified on a fully resolved active board. A legal reply can refute an extrapolated mate-in-one claim. A broken principal variation in another world only establishes that the line did not transfer. Longer mating claims remain estimates.
- Probes are bounded and incomplete. The verifier can miss a defense requiring a combination of powers that it never draws, a reply on a quiet branch, or a longer tactical sequence. A missing witness is not a clearance. The referee still decides actual legality.

## Recorded positions

The fixture contains the original mappings, public move records and sampled lines from the two supplied exports. The actual mappings are used by the offline referee to replay the games and audit outcomes. Both benchmark sides send only observer-scoped positions, public history and beliefs to their workers.

In `schrodingers-chess-game-2026-12-13-12-30-14.md`, all three recorded worlds made H2→C2 at ply 46 an actual checkmate. The real board admitted A1→C2. The public posterior gave A1 Knight power probability 1/6. The directed verifier found that legal reply and a 580-centipawn one-recapture loss, so the sampled consensus did not remain an unconditional mate forecast.

The second export, `schrodingers-chess-game-2026-12-13-12-55-24.md`, contains selected positive mate forecasts with differing distances at plies 43, 45 and 47. At ply 43 the verifier found G7→G6 in a world with Rook power on G7, omitted from the three recorded worlds. The posterior probability of that power was 13.3%. The verifier treats the reply as a plausible deviation from a principal variation. The actual sequence ended in White checkmate at ply 53.

## Matched browser replays

Five seeds across the four reported positions produced 20 decisions per arm, with both AI colors represented. All 40 applied Fairy-scored moves. The referee rejected zero candidates and neither arm used emergency fallback.

| Outcome | OFF | ON |
| --- | ---: | ---: |
| Applied move with sampled mate-in-one consensus refuted by the actual board | 2 | 0 |
| Immediate net material exposure of at least 500 cp | 3 | 1 |
| Missed immediate win / allowed immediate winning reply | 0 / 0 | 0 / 0 |
| Median completed depth | 11 | 11 |
| Median / p95 decision latency | 1,441 / 1,478 ms | 1,445 / 1,486 ms |

Verification changed the leading candidate in five decisions within its own search. It selected H2→B8 in place of H2→C2 in both seeds that reproduced the queen blunder, and the actual referee audit found no immediate net material loss after H2→B8. Verification took 5.65 ms at the median, 8.8 ms at p95 and 9.7 ms at the maximum in these positions. Timed search can change its root results between repetitions even with an identical sampling seed.

Ten additional archived positions per arm produced one 500-centipawn exposure each. Each arm used Fairy throughout, with no referee rejection, false mate-in-one assessment, available immediate win missed, or immediate winning reply. Verification changed three candidates and both arms had median depth 9.

## Color-swapped browser games

Both arms used the same three worlds and 1,800 ms budget, with one verifier-enabled side per game. All four games ended by checkmate. Verification won as White and as Black on seed 411 in 79 and 96 plies. It lost as White and as Black on seed 29 in 24 and 37 plies. No game was drawn or stopped by a ply cap.

| Outcome | OFF | ON |
| --- | ---: | ---: |
| Fairy-scored moves | 116/118 | 118/118 |
| Referee rejected candidates / emergency decisions | 0 / 0 | 1 / 0 |
| Applied move with sampled mate-in-one consensus refuted by the actual board | 1 | 0 |
| Missed immediate win / allowed immediate winning reply | 0 / 3 | 1 / 2 |
| Immediate net material exposure of at least 500 cp | 7 | 9 |
| Median completed depth | 9 | 9 |
| Median / p95 decision latency | 1,434 / 1,487 ms | 1,437 / 1,473 ms |

The two OFF substitutions used Legacy after the candidate discovery allocation expired. The ON missed win occurred on a turn where verification kept the original search leader. The verifier changed nine decisions and its own elapsed time was 1.1 ms at the median, 15.3 ms at p95 and 23.6 ms at the maximum. The actual-power tactical audit measures immediate legal replies and one recapture, with no claim that the AI could know those outcomes from its view.

The experiment stays disabled by default. The reported queen blunder has a repeatable fix in the verifier, and search depth and latency held in the sample. The full-game material audit was mixed and the match result flipped across the two layouts. These tests are too small to establish a general playing-strength result.

Validation passed with 126 automated tests and both production builds. Edge applied Fairy-scored moves on 18 smoke-test decisions. The default build covered normal games and rematches, offline reload, 4× CPU throttling, worker-load recovery and delayed UCI replies. The enabled build confirmed the new diagnostics without enabling concealment. Physical mobile play was not tested.

## Reproduce

Run from `src` using Edge or Chromium. Set `CHROME_PATH` as needed. Both arms use normal three-world play and matched seeds.

```bash
FAIRY_VERIFY=off FAIRY_SEEDS=2,7,12 node ai/replayWorkerIncident.mjs 4b4ba250848bb4485fce6612eb687dade47fff41 fairy-tactics 1 /tmp/tactical-before.json
FAIRY_SEEDS=2,7,12,17,29 node ai/replayWorkerIncident.mjs working fairy-tactics 1 /tmp/tactical-ab.json
FAIRY_TACTICAL_ARCHIVE=1 FAIRY_SEEDS=12 node ai/replayWorkerIncident.mjs working fairy-tactics 1 /tmp/tactical-archive.json
FAIRY_SEEDS=411 FAIRY_PLIES=110 node ai/replayWorkerIncident.mjs working fairy-tactical-match 1 /tmp/tactical-match.json
FAIRY_SEEDS=29 FAIRY_PLIES=95 node ai/replayWorkerIncident.mjs working fairy-tactical-match 1 /tmp/tactical-match-29.json
```

To smoke-test the current build with verification explicitly disabled, build with `VITE_FAIRY_TACTICAL_VERIFICATION=0` and run `FAIRY_SMOKE_EXPECT_TACTICAL_VERIFICATION=0 node ai/fairy/browserSmoke.mjs ../dist normal`.
