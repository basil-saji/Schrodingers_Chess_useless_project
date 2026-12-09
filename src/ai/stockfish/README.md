# Stockfish 19 browser engine

This experimental branch starts at `single` commit `85185358b1d2fa5a836386ee904d09e3d4bfb1b2`. Pick **Stockfish 19 (experimental)** or **Legacy** in the singleplayer engine selector before starting a game. Multiplayer uses its existing code path.

## Search and rules

The game worker receives the observer’s public transcript and beliefs. It draws up to three representative worlds with the existing joint probability engine. The adapter encodes resolved movement powers, eligible castling rights, effective en passant, clocks, and the reversible history it can reconstruct. It rejects unsupported roots. Stockfish enumerates each accepted root with UCI perft, and the adapter requires the exact referee move set before using scores.

The same single-threaded WASM worker handles sequential UCI commands across the match. Discovery uses MultiPV and includes tactical and immediate-winning referee intents. The orchestrator searches common candidates with `searchmoves` in every distinct world. Independent draws retain their empirical probability mass, with identical positions searched once. Candidate ranking uses bounded, root-perspective centipawn utility, a separate mate scale, and a downside penalty. Each winning candidate needs scores in all represented worlds. The referee validates executed moves against the actual position. Separate resolved searches can still value continuations that depend on knowing which world is real.

The existing 1,800 ms budget covers inference, readiness, discovery, and evaluation. The Stockfish scheduler leaves time for the legacy search if a world is unsuitable, scores are incomplete, or the worker fails. The game shows the reason when it falls back, and Game Debug Export records the backend, world coverage, UCI timing, and selected scores. A timed-out command retires the nested worker so an old `bestmove` cannot settle a new search. The outer worker retains its existing watchdog and cancellation behavior.

## Compatibility

Unmodified Stockfish 19 is usable on a restricted subset of resolved positions. **All 40 randomized openings tested had at least one incompatible condition.** Ordinary chess forbids pawns on either back rank. Schrödinger’s Chess can start with them there. After such a pawn reaches its usual double-advance rank, our rules remember that it already moved. Ordinary FEN has no field for that distinction. The variant also recognizes a royal capture in positions Stockfish rejects because the inactive king is already attacked. No pieces or moves are transformed to bypass validation.

A source-level extension involves more than changing FEN validation in [`Position::set`](https://github.com/official-stockfish/Stockfish/blob/sf_19/src/position.cpp). The double-advance eligibility bit would have to survive make/unmake and participate in position keys, repetition, FEN, and both pawn generation and pseudo-legality. Royal capture requires variant terminal handling and review of search assumptions about both kings. Back-rank pawns require validation of move generation and NNUE behavior outside its usual training positions. These changes would require a separate WASM build and rules-equivalence testing. This branch keeps the official Stockfish 19-derived binary and keeps the game’s referee, beliefs, full-belief tactical screening, and legacy search intact.

## Build and benchmarks

From the repository root, run `npm ci`, then `npm run dev` or `npm run build`. The production service worker precaches the versioned WASM and its matching loader. Once the PWA finishes its initial cache, it needs no chess API or engine download. From `src`, with Node 22+ and Chromium, run:

```powershell
npm --prefix .. test -- --configLoader runner --maxWorkers 2
node ai/replayWorkerIncident.mjs working stockfish
node ai/replayWorkerIncident.mjs working stockfish-duel
```

Set `CHROME_PATH` when using Edge or a non-default Chromium installation. The browser comparison exercises the actual controller and workers with four observer-scoped positions, shared evidence and seeds. The fixture supplies explicit synthetic constraints so the test can exercise several eligible worlds. Browser perft matched the referee on castling, en passant, capture promotion, and checkmate. The endgame driver swaps backend colors on a queen and a rook conversion fixture. These are sanity checks, with no basis for an Elo claim.

The four-position comparison observed one cold initialization fallback and three successful cross-world decisions covering 3, 3, and 2 distinct resolved positions. Those Stockfish decisions took about **1.49 s** each. Legacy took **1.60–1.72 s** on the same inputs. Each selected move had zero immediate net capture exposure in the offline referee’s one-capture, one-recapture check. Depth values are engine-specific. The four small endgame runs ended in checkmate, with two wins per backend following the fixture’s advantaged color. There were two reported legacy substitutions in the selected Stockfish seat, one during initialization and one UCI deadline. All resulting moves were accepted by the referee. The production Edge test reloaded the PWA offline and read the exact 1,845,971-byte WASM through its service worker.

| Verified single-thread WASM | Download before compression | Ready in Node | Sampled peak Node RSS |
| --- | ---: | ---: | ---: |
| Lite | 1.85 MB | 329 ms | 98 MiB |
| Full | 99.17 MB | 1,289 ms | 456 MiB |

These are one cold desktop process per build, with a 16 MB hash and 300 ms search. RSS includes the Node process. Browser startup varies with scheduling and transport. Mobile hardware and browser peak heap remain unmeasured. The bundled Lite version avoids cross-origin-isolation requirements and the substantially larger full-network resource cost.

## Source and licensing

The unmodified [Stockfish.js 19.0.1 Lite release](https://github.com/nmrugg/stockfish.js/releases/tag/v19.0.1) derives from [official Stockfish 19](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19), upstream commit `edb0d9db6731067ec50ce619ff372b463bc4dd5d`. The production build includes the GPLv3 notice, corresponding source archive, and the exact embedded `nn-61e7af4bb97d.nnue` network as downloads. The runtime uses the copy of the network already embedded in the WASM. Asset checksums and build directions accompany the engine. [Source notice](vendor/SOURCE.md) · [GPLv3 license](vendor/Copying.txt)
