# AI worker incident on December 9, 2026

## Confirmed findings

- Both supplied exports used the unversioned transport and generic error strings present at `5c6b414`. They lack fields that `7255abf` introduced and that both `3dbb533` and `38147f6` write unconditionally. This identifies an older export format. It does not identify the exact client commit, worker asset, or browser condition in the affected sessions.
- The README’s original public URL served an older client without the Game Debug Export or AI worker. The active Vercel preview for `single` served `38147f6`, and its worker asset returned HTTP 200 with JavaScript MIME type and matching provenance. A real Edge smoke test on that preview made two successful moves and maintained beliefs. The intended preview and the older public URL are separate deployments.
- Returning HTTP 404 for the compiled worker reproduced `ERROR_FALLBACK / worker error or unavailable` in the `5c6b414` controller. Holding that request open reproduced `WORKER_FALLBACK / worker deadline` at roughly 1.92 seconds. A missing asset and a stalled startup can therefore look like the two reported groups. There is no network trace from the original sessions proving either condition occurred there. The unversioned controller collapsed worker module errors, construction errors, request posting errors, and worker exceptions into the same generic text.
- Neither `3dbb533` nor `38147f6` reproduced a worker fault across the 95 recorded positions with working locally served assets. Each decision replays the original legal transcript and applies the new decision only as an offline check, so it cannot change subsequent fixture positions. The reports do not support attributing the incident to the joint inference algorithm.
- Earlier direct benchmarks bypassed the browser worker and earlier browser smoke tests used functioning assets on a clean local origin. They tested compute behavior but did not attest the deployed app or detect missing, stalled, incompatible, or cached assets.

## Fix

The App now uses [browserWorker.ts](browserWorker.ts) for readiness, build and protocol verification, request IDs, cancellation, and diagnosis. The worker identifies its asset and stage, and valid completed rankings are checkpointed after screening, completed depth layers, and final tactical work. A deadline or later runtime fault can use the latest valid checkpoint with a degraded-search marker. The 1,800 ms computation target, 45 ms grace, and 1,915 ms controller watchdog remain unchanged. Startup gets at most two failed attempts per game before the circuit opens. A rematch resets it.

The joint solver observes both a state limit and a time budget. A bounded factorized proposal still rejects assignments that violate recorded check clauses. Threat probability queries honor their deadline. Optional snapshots and response details cannot invalidate a usable ranking. The controller records load/runtime/deserialization/timeout failures and asset identity, and the debug export separates those failures from emergency decision type.

During validation, a proposed 40 ms inference sub-deadline produced a tactical fallback on match 2, ply 70 after a 66 ms scheduling interval. The same position had succeeded before that artificial limit. The initial posterior now uses the actual search deadline and keeps its state-count cap. Late optional threat probes retain their narrower deadlines.

The emergency tactical ranking runs on the observer’s public position and current belief weights. It favors material and positional improvement, discounts defended exposure, and penalizes immediate reversals. It does not run the joint solver or the recursive search. The referee validates each intent and retains its legal-only last resort. The App keeps the accepted root’s evidence rather than retaining every ranked root for the whole game.

## Reproducing and verifying

Run from `src` with Node 22+ and a Chromium browser. Set `CHROME_PATH` if Chrome is installed at a different path or if you use Edge. The JSON fixtures contain only opening powers, recorded moves, and the recorded failure classifications and times. They can be regenerated with `workerIncidentFixture.mjs` from the two original exports.

```powershell
npm --prefix .. test -- --configLoader runner --maxWorkers 1
npm --prefix .. run build
node ai/replayWorkerIncident.mjs 5c6b414 missing-asset
node ai/replayWorkerIncident.mjs 5c6b414 stalled
node ai/replayWorkerIncident.mjs 3dbb533 95
node ai/replayWorkerIncident.mjs 38147f6 95
node ai/replayWorkerIncident.mjs working 95
node ai/replayWorkerIncident.mjs working m2p70
node ai/replayWorkerIncident.mjs working 6 3
node ai/replayWorkerIncident.mjs working games
```

The replay driver bundles the actual worker and drives the actual request controller. For older refs it extracts the request closure from `App.tsx`; the older worker API does not expose a seed. The fixed worker takes a deterministic replay seed. The public game state, move sequence, and position are identical across revisions. CPU throttling here is Chromium emulation, not a measurement on a phone. Browser heap samples are page heap readings and do not measure retained worker memory.

For the real HTML entry and result export, serve `dist` and run `node ai/verifyWorkerExport.mjs <url> belief-continuity` and `node ai/verifyWorkerExport.mjs <url> full-games`. The `watchdog` and `restart` modes cover intentional disruption on the App. The full-game driver acts only through the human side’s board controls.

On [the public single-branch preview](https://useless-project-temp-git-single-basil-sajis-projects.vercel.app/), check `/build-info.json` against `git rev-parse single`, then pass that SHA as the third argument to the belief-continuity smoke test. It verifies both the client export and real worker identity. The original public URL has separate routing. No Vercel alias or branch configuration was changed by these source fixes.

## Results

| Run | Decisions | Fallbacks | Move wall p50 / p95 | Mean completed depth | Mean main nodes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Affected exports | 95 | 95 | Two failure timing groups | 0 | 0 |
| `3dbb533` browser replay | 95 | 0 | 1,600 / 1,801 ms | 2.53 | 9,413 |
| `38147f6` browser replay | 95 | 0 | 1,612 / 1,739 ms | 2.42 | 9,592 |
| Corrected browser replay | 95 | 0 | 1,598 / 1,649 ms | 2.92 | 24,380 |

The corrected replay had no exceptions, failed asset requests, or watchdog decisions. Maximum move wall time was 1,802 ms. The p95 reported inference and threat times were 2.0 and 15.9 ms. The p95 Chrome page heap sample was 7.1 MB, compared with 6.2 MB on `38147f6`. These heap samples do not establish a retention change. The replays used the same recorded positions and browser build tooling. Runs differed in random-source control and machine load, so neither node counts nor elapsed time establish a speed or playing-strength improvement.

Two complete games on the locally served production App ended in checkmate with 20 and 18 AI decisions, one for each AI color, and zero fallbacks. The development App and production App passed belief continuity, and the production App passed the injected watchdog and restart tests. A six-position run at 3× Chromium CPU throttling on the patched pipeline delivered six legal search decisions with zero fallbacks. Its p95 was 1,815 ms. These tests did not access the original user browser profile, network route, cache contents, or incident-time deployment logs.
