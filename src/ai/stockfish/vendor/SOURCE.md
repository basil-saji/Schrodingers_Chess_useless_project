# Stockfish 19 Schrodinger-v1

This single-threaded browser engine is derived from official Stockfish `sf_19`
(`edb0d9db6731067ec50ce619ff372b463bc4dd5d`) via Stockfish.js `v19.0.1`.
Stockfish and Stockfish.js are copyright their contributors. The original
code and variant changes are distributed under GPL version 3.

- Stockfish release https://github.com/official-stockfish/Stockfish/releases/tag/sf_19
- Stockfish.js source https://github.com/nmrugg/stockfish.js/tree/v19.0.1
- License [/stockfish-19.COPYING.txt](/stockfish-19.COPYING.txt)
- Pinned source [/stockfish-js-19.0.1-source.tar.gz](/stockfish-js-19.0.1-source.tar.gz)
- C++ variant patch [/sf19-schrodinger.patch](/sf19-schrodinger.patch)
- Build script [/build.sh](/build.sh) and dependency lock [/stockfish-js.package-lock.json](/stockfish-js.package-lock.json)
- Embedded weights [/nn-61e7af4bb97d.nnue](/nn-61e7af4bb97d.nnue)

Download the archive, patch, build script, lockfile, and NNUE into the same
directory. Activate Emscripten **6.0.9**, then run `bash build.sh /tmp/stockfish-build`.
The script verifies the archive and net, applies the exact patch, and builds
with Stockfish.js's single-thread Lite target (`wasm32`, SIMD128, full LTO,
Asyncify, 128 MiB initial WASM address space, embedded Lite net).

| File | SHA-256 |
| --- | --- |
| Variant loader | `d4d383f053339d3e834d0148ccba3b59e6d7bee06e3b60350a069c3c5457b6bf` |
| Variant WASM | `cc57fbbf044302ad7f372838124b60908ad1fe12e9f8d0ea7fc7fb612ed3f93d` |
| Source patch | `52fef52a74c221239d190304851b6d978ac7e41f3f8ce7a60089f5dbc4763716` |
| Stockfish.js archive | `a18aa8a871f5265014b110b3e07804ff3637899d2e189be6ded2b99e2c17a10e` |
| Embedded Lite net | `61e7af4bb97d51eeeb25d322916f86513b5cd3a827ce189c98c6e31946f99e5b` |
