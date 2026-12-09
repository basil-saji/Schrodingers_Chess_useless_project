#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
vendor="$here/../vendor"
[[ -f "$vendor/stockfish-js-19.0.1-source.tar.gz" ]] || vendor="$here"
output="$(realpath -m "${1:?Pass an output directory}")"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

archive="$vendor/stockfish-js-19.0.1-source.tar.gz"
weights="$vendor/nn-61e7af4bb97d.nnue"
echo "a18aa8a871f5265014b110b3e07804ff3637899d2e189be6ded2b99e2c17a10e  $archive" | sha256sum -c
echo "61e7af4bb97d51eeeb25d322916f86513b5cd3a827ce189c98c6e31946f99e5b  $weights" | sha256sum -c
tar -xzf "$archive" -C "$work" --strip-components=1
cd "$work"
patch -p1 --fuzz=0 < "$here/sf19-schrodinger.patch"
mkdir -p "$output"
cp "$weights" src/

if [[ "${2:-}" == native ]]; then
    make -C src -j "${JOBS:-4}" build ARCH=x86-64 LITE_NET=yes
    cp src/stockfish "$output/stockfish19-schrodinger"
else
    cp "$here/stockfish-js.package-lock.json" package-lock.json
    npm ci --ignore-scripts --no-audit --no-fund
    node build.js --single-threaded --lite --no-split --strict-em-check --basename=stockfish-19-schrodinger -f
    cp src/stockfish-19-schrodinger.{js,wasm} "$output/"
    sha256sum "$output"/stockfish-19-schrodinger.{js,wasm}
fi
