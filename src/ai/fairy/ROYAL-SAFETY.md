# Hidden-world royal safety and search budgets

This report covers the original royal-safety change. See [the production search report](PRODUCTION-SEARCH.md) for the current default and combined benchmark.

The December 13 debug export records White D2→D4 followed by Black F7→E6. In its three recorded hypothetical positions, F7→F6 was the only move legal in all three. F7→E6 was legal in none. The real referee rejected F7→F6 because the F2 piece had Rook power, which White's move had not revealed. The attached export supplied the offline fixture and reconstruction. The worker received the observer-scoped board, beliefs and independent sampling seed.

Using the previous production worker at `29f156d`, 12 Edge replays of the position produced seven Legacy substitutions for empty shared-root coverage and five referee tactical fallbacks after Fairy finished. Harness seed 12 reproduced F7→F6 as the only ranked move and F7→E6 as the fallback. With the fix at the same 3-world, 1,800 ms setting, all 12 turns applied an engine intent, including one explicitly labeled safety alternative. Seed 12's joint screen estimated F7→F6 exposure at 55.2% from possible Rook and Queen power on F2. It retained F7→E6 via a belief-consistent targeted world, and the referee accepted it after two illegal ranked moves. The independent test also reconstructs the export's exact three worlds.

## Search policy

- Fairy discovers candidates separately in each distinct representative world. The shortlist also admits high-coverage and lower-risk alternatives. Cross-world evaluation sends only the candidate moves legal in each world. The mean and downside use scored compatible worlds, with a separate penalty for sampled illegality and inferred royal exposure. The penalty uses the larger signal to limit double-counting.
- Public geometry and the joint posterior estimate whether a candidate leaves the royal attacked. Where joint inference runs out of time, the screen uses a labeled sum of marginal probabilities capped at 1. Targeted scenarios condition on missing attacker powers or exclude possible attackers around a royal escape. Such probes can verify an alternative in a feasible world. They carry no representative probability mass.
- The ordered reserve includes representative, targeted and public-geometry intents. All adjacent royal escapes are retained even when absent from the probabilistic sample. Only the referee sees the actual powers and checks those intents. An accepted reserve move is labeled `fairy-safety-alternative`; it is separate from a Fairy-scored move and from an emergency fallback. Exports list ranked moves, reserve provenance, candidate coverage, royal threats, and rejection reasons for attempted moves.
- The internal presets share the same persistent WASM process. Cold initialization stays outside the decision clock. The worker soft deadline, browser watchdog and native allocations derive from the chosen preset. Duplicate positions retain their sample weight and share adaptation, root checks and search. Resolved live powers use one world and the saved search time goes to that position.

## Matched positions

Each setting used 24 decisions in Edge. The set comprises 12 seeds on the rejection fixture, eight archived tactical positions, and four openings across both AI colors with seeds 29 and 137. All runs used the same starting layouts, observer information and seed per position. The material audit checks for an immediate opposing capture and discounts it by one available recapture. A loss of 500 centipawns or more is counted below. The mate and material audits use the actual powers offline, after Fairy has decided.

| Preset | Worlds / ms | Fairy-scored / reserve / emergency | Turns with a rejected candidate | Median / p95 decision ms | Median depth / nodes | Median distinct worlds / scored candidates | Median ms per UCI search |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 3 / 1,800 | 23 / 1 / 0 | 6 | 1,438 / 1,504 | 9 / 156,363 | 3 / 6 | 231 |
| Extra thinking | 3 / 2,500 | 23 / 1 / 0 | 5 | 2,120 / 2,133 | 9 / 241,033 | 3 / 6 | 342 |
| Expanded | 5 / 2,500 | 24 / 0 / 0 | 4 | 2,117 / 2,132 | 9 / 232,905 | 5 / 6 | 204 |
| Proportional comparison | 5 / 3,000 | 24 / 0 / 0 | 5 | 2,557 / 2,590 | 9 / 321,791 | 5 / 6 | 248 |

Every setting had zero missed immediate wins, zero immediate winning replies and one 500-centipawn exposure. The previous Fairy engine had the same tactical audit results on the eight archived positions. Depending on the preset, the safety screen constructed 33–37 directed scenarios across the 24 decisions and recorded 216–241 candidate–attacker literals, with the same threat counted separately when it affected multiple candidates.

## Browser full games

Color swaps reused seed 411 and the same initial powers. Only the experimental Fairy side received the Expanded budget. The historical backends kept their production budgets. Runs used timed UCI and some browser batches ran concurrently. Individual node counts and playing outcomes can therefore vary even with a fixed seed.

| Experimental profile | Opponent | As White | As Black | Experimental Fairy-scored moves |
| --- | --- | --- | --- | ---: |
| Expanded | Legacy from `single` | Loss, checkmate in 76 plies | Win, checkmate in 34 plies | 55 / 55 |
| Expanded | Stockfish 19 Lite from `single-derived` | Win, checkmate in 87 plies | Incomplete at 110 plies | 99 / 99 |
| Expanded | Previous Fairy from `single-fair` | Win, checkmate in 43 plies | Win, checkmate in 34 plies | 39 / 39 |
| Fixed Baseline | Previous Fairy from `single-fair` | Loss, checkmate in 40 plies | Loss, checkmate in 53 plies | 46 / 46 |
| Expanded | Fixed Baseline | Loss, checkmate in 106 plies | Win, checkmate in 50 plies | 78 / 78 |

The Expanded side recorded no referee rejections or fallback in its six games against the historical backends. Its offline audit counted one immediate winning reply allowed, zero missed immediate wins and nine 500-centipawn exposures across 193 decisions. Stockfish 19 used Legacy for six of its turns. The ply-capped game has no game result.

In the direct pair, both presets applied Fairy-scored moves on all 78 decisions each with no rejected moves or fallback. Each allowed one immediate winning reply and missed zero immediate wins. The material audit counted one 500-centipawn exposure for Expanded and six for Baseline. These results come from one layout and two different game trajectories.

For this experiment the default remained 3 worlds / 1,800 ms. Expanded sampled more distinct worlds and reduced initial referee rejections on the matched positions. Both settings avoided emergency fallback and tied on the measured tactical outcomes in those positions, and they split the direct games by color. Expanded added about 680 ms at the median. The full games do not establish a strength gain. Under severe uncertainty the referee can still reject every supplied intent and use an emergency fallback. Public geometry screens the royal destination, and castling transit safety is checked by the referee and sampled legal roots.

The TypeScript production build, 117 automated tests, and 15 first decisions across five production Edge scenarios passed. The browser scenarios covered normal play and rematch, offline reload, 4× CPU throttling, worker recovery, and delayed UCI replies. Physical mobile performance remains unverified.

## Reproduce

Run the following from `src`. Set `CHROME_PATH` to an Edge or Chromium executable when needed.

```bash
node ai/replayWorkerIncident.mjs 29f156dfe61a39eaad52a6279f5a01e2609bb000 fairy-rejection 1 /tmp/before.json
FAIRY_PROFILES=baseline,extra,expanded,proportional node ai/replayWorkerIncident.mjs working fairy-rejection 1 /tmp/after.json
node ai/replayWorkerIncident.mjs working fairy-presets 1 /tmp/tactics.json
node ai/replayWorkerIncident.mjs working fairy-openings 1 /tmp/openings.json
FAIRY_SEEDS=411 FAIRY_PLIES=110 FAIRY_PROFILE=expanded FAIRY_RIVAL=legacy node ai/replayWorkerIncident.mjs working fairy-match 1 /tmp/legacy.json
FAIRY_SEEDS=411 FAIRY_PLIES=110 FAIRY_PROFILE=expanded FAIRY_RIVAL=stockfish19 node ai/replayWorkerIncident.mjs working fairy-match 1 /tmp/stockfish19.json
FAIRY_SEEDS=411 FAIRY_PLIES=110 FAIRY_PROFILE=expanded FAIRY_RIVAL=fairy node ai/replayWorkerIncident.mjs working fairy-match 1 /tmp/previous-fairy.json
FAIRY_SEEDS=411 FAIRY_PLIES=110 FAIRY_PROFILE=baseline FAIRY_RIVAL=fairy node ai/replayWorkerIncident.mjs working fairy-match 1 /tmp/baseline-vs-previous.json
FAIRY_SEEDS=411 FAIRY_PLIES=110 FAIRY_PROFILE=expanded node ai/replayWorkerIncident.mjs working fairy-profile-match 1 /tmp/expanded-vs-baseline.json
```
