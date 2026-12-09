# Stockfish 19 Lite (single-thread)

Stockfish and Stockfish.js are copyright their respective contributors and distributed under GPL version 3. The license is included as Copying.txt and published at /stockfish-19.COPYING.txt.

- Source and browser build instructions https://github.com/nmrugg/stockfish.js/tree/v19.0.1
- Corresponding source archive https://github.com/nmrugg/stockfish.js/archive/refs/tags/v19.0.1.tar.gz
- Stockfish reference release https://github.com/official-stockfish/Stockfish/releases/tag/sf_19 (edb0d9db6731067ec50ce619ff372b463bc4dd5d)
- Binary release and checksums https://github.com/nmrugg/stockfish.js/releases/tag/v19.0.1

The browser files are the unmodified release assets stockfish-19-lite-single.js and stockfish-19-lite-single.wasm. The Lite network is embedded in the WASM. Reproduce this target using the release's `npm run build-single-lite` command and its compiler and network prerequisites. Stockfish.js Lite layers browser and size-optimized changes on Stockfish 19.

- Embedded Lite weights (`nn-61e7af4bb97d.nnue`) https://data.stockfishchess.org/nn/nn-61e7af4bb97d.nnue
- Local source and weights accompany the binary under `/stockfish-js-19.0.1-source.tar.gz` and `/nn-61e7af4bb97d.nnue`.

SHA-256 for JS `ccb130d7ff29408531c47d859a49f91d59d4f482d05a53eb1a3231a4f624c91a`

SHA-256 for WASM `ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de`
