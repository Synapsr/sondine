#!/usr/bin/env bash
# Fetch pinned whisper.cpp v1.8.3, apply the DiCoW FDDT/STNO/DTW patch, and build
# libwhisper, whisper-quantize, and sondine-dicow-cli (Metal, Release).
set -euo pipefail

WHISPER_REPO="https://github.com/ggml-org/whisper.cpp.git"
WHISPER_TAG="v1.8.3"
WHISPER_COMMIT="2eeeba56e9edd762b4b38467bab96c2517163158"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${1:?Usage: $0 <work-dir>}"
SRC_DIR="$OUT_DIR/whisper.cpp"
BUILD_DIR="$OUT_DIR/build"
BIN_DIR="$OUT_DIR/bin"

mkdir -p "$OUT_DIR" "$BIN_DIR"

if [ ! -d "$SRC_DIR/.git" ]; then
  git clone --depth 1 --branch "$WHISPER_TAG" "$WHISPER_REPO" "$SRC_DIR"
fi

ACTUAL="$(git -C "$SRC_DIR" rev-parse HEAD)"
if [ "$ACTUAL" != "$WHISPER_COMMIT" ]; then
  echo "ERROR: expected whisper.cpp commit $WHISPER_COMMIT, got $ACTUAL" >&2
  exit 1
fi

# Reset and apply patch cleanly (idempotent)
git -C "$SRC_DIR" checkout -- .
git -C "$SRC_DIR" apply "$SCRIPT_DIR/dicow-whisper-cpp.patch"

cmake -G Ninja -S "$SRC_DIR" -B "$BUILD_DIR" \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_SHARED_LIBS=OFF \
  -DGGML_METAL=ON \
  -DGGML_METAL_EMBED_LIBRARY=ON \
  -DGGML_NATIVE=OFF \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF \
  -DWHISPER_BUILD_EXAMPLES=ON

cmake --build "$BUILD_DIR" --target whisper whisper-quantize --parallel

clang++ -std=c++17 -O2 -Wall -Wextra \
  -I "$SRC_DIR/include" -I "$SRC_DIR/ggml/include" -I "$SRC_DIR/examples" \
  "$SCRIPT_DIR/dicow-cli.cpp" \
  "$BUILD_DIR/src/libwhisper.a" \
  "$BUILD_DIR/ggml/src/libggml.a" \
  "$BUILD_DIR/ggml/src/libggml-cpu.a" \
  "$BUILD_DIR/ggml/src/ggml-metal/libggml-metal.a" \
  "$BUILD_DIR/ggml/src/ggml-blas/libggml-blas.a" \
  "$BUILD_DIR/ggml/src/libggml-base.a" \
  -framework Accelerate -framework CoreFoundation -framework Foundation -framework Metal -framework MetalKit -lz \
  -o "$BIN_DIR/sondine-dicow-cli"

cp "$BUILD_DIR/bin/whisper-quantize" "$BIN_DIR/whisper-quantize"
echo "Built $BIN_DIR/sondine-dicow-cli and $BIN_DIR/whisper-quantize"
