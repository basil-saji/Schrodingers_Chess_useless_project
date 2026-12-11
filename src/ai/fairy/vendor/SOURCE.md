# Fairy-Stockfish corresponding source

The engine uses the official [Fairy-Stockfish WebAssembly port](https://github.com/fairy-stockfish/fairy-stockfish.wasm/tree/718ebc6801702408f6650598cc52bcf87946696c) at `718ebc6801702408f6650598cc52bcf87946696c`. The separately maintained [native project](https://github.com/fairy-stockfish/Fairy-Stockfish/tree/4779441312a5ddfbee5e340ce46a6b95d23cd421) was inspected at `4779441312a5ddfbee5e340ce46a6b95d23cd421`.

The upstream files and this variant patch are provided under GPLv3. The production build serves the license, exact source archive, patch, rule configuration, and browser build scripts together under `/fairy-source/`. In a directory containing those files, use Emscripten 6.0.9 and run `bash build.sh /tmp/fairy-build`. The build uses the port’s Asyncify command input, single-thread search, and handcrafted evaluation without an embedded neural network.

| Asset | SHA-256 |
| --- | --- |
| Corresponding upstream archive | `7f1b7c6476a4604bec6839a4eaea14bd953610b3c2a1452f50ba51a7f3f677ff` |
| Browser loader | `eaffbaab126c1e24e8606ed50b90a6ab7f4af8993cb69d56a3373e3a26c0eb97` |
| WASM | `cba061cd4247e6d76dfd1576a3dcb0e9eab326e2d3a0a0fa96fda1cd599cc9d1` |
| Variant patch | `29661e46e5a55b35cee354f6c1ec8660d8cb3b00b2400ad49baed9c800921bb9` |
