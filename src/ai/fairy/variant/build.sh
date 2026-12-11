#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
output="$(realpath -m "${1:?Pass an output directory}")"
archive="$here/../vendor/fairy-stockfish-wasm-source.tar.gz"
[[ -f "$archive" ]] || archive="$here/fairy-stockfish-wasm-source.tar.gz"
echo "7f1b7c6476a4604bec6839a4eaea14bd953610b3c2a1452f50ba51a7f3f677ff  $archive" | sha256sum -c
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
tar -xzf "$archive" -C "$work"
cd "$work"
patch -p1 --fuzz=0 < "$here/schrodinger.patch"
{
    printf 'static const char SchrodingerConfig[] = R"variant(\n'
    cat "$here/schrodinger.ini"
    printf '\n)variant";\n'
} > src/schrodinger_config.h
mkdir -p "$output"
if [[ "${2:-}" == native ]]; then
    make -C src -j "${JOBS:-4}" build ARCH=x86-64 nnue=no largeboards=no
    cp src/stockfish "$output/fairy-stockfish"
    exit
fi
emcc --version | head -1 | grep -F 6.0.9
cd src
read -ra sources <<< "$(sed -n '/^SRCS =/,/^$/p' Makefile | tr '\n\\' ' ' | sed 's/^SRCS = //')"
em++ "${sources[@]}" -o "$output/fairy-schrodinger.js" -O3 -std=c++17 \
    -DSCHRODINGER_SINGLE -DNNUE_EMBEDDING_OFF -DIS_64BIT -DNO_PREFETCH \
    -DEM_COMMIT=718ebc6 -DEM_UPSTREAM=718ebc6 -DEM_EMSCRIPTEN=6.0.9 \
    --pre-js "$here/preamble.js" -sMODULARIZE=1 -sEXPORT_NAME=FairyStockfish \
    -sASYNCIFY=1 -sASYNCIFY_STACK_SIZE=65536 \
    '-sASYNCIFY_IMPORTS=["emscripten_utils_getline_impl"]' \
    '-sEXPORTED_FUNCTIONS=["_main","_malloc"]' \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sSTACK_SIZE=8388608
cat "$here/worker-post.js" >> "$output/fairy-schrodinger.js"
sha256sum "$output"/fairy-schrodinger.{js,wasm}
