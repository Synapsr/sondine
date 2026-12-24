#!/usr/bin/env bash
# Rebuilds the two GGML files of DiCoW v3.3 large that Sondine downloads
# (ADR 067), byte for byte, from BUT-FIT's own weights, so anyone can check
# the sha256 the catalog pins:
#   1. checks BUT-FIT/DiCoW_v3_3_large at revision e4198692 (the two
#      safetensors shards by sha256, config.json and vocab.json by git blob),
#   2. fetches whisper.cpp v1.8.3, applies Sondine's patch (checked by its
#      sha256) and builds its quantizer,
#   3. converts to GGML F16 (convert-dicow-to-ggml.py: CTC head removed, the
#      33 FDDT layers kept in F32), then quantizes to Q8_0 and Q5_0,
#   4. prints the sha256 of each file.
#
#   reproduce.sh <DiCoW_v3_3_large dir> <work dir>
#
# Needs git, cmake, a C++ compiler and Python 3.11 with requirements.txt
# (numpy and safetensors at the versions that wrote the published files).
# About 12 GB on <work dir>: the F16 file (2.9 GB), the two others, the build.
# Network: only git's fetch of whisper.cpp; the model directory is the
# caller's (`hf download BUT-FIT/DiCoW_v3_3_large --revision e4198692…`).
set -euo pipefail

MODEL_REVISION="e4198692189ff6058eaa1e7b63401911e0d78974"
SHARD_1_SHA256="b66df5235d4ba96507a6b6f5b6643e832e4f3e2cf2e4d66901b053f24dfcca8a"
SHARD_2_SHA256="674dc925b83723d23582867fe09eb0c23d41d4d6c70006964028a9489db82c57"
CONFIG_BLOB="d4da784f7721dfdf93988cb3a8b5c70afe890a85"
VOCAB_BLOB="b45bc0e97a5511c917c112c42231cdbf455e200d"
WHISPER_REPOSITORY="https://github.com/ggml-org/whisper.cpp"
WHISPER_REVISION="2eeeba56e9edd762b4b38467bab96c2517163158"
PATCH_SHA256="a392b4f5ada7d78bd63b90466e8053c2ccdf7f9d9d78f6bbcf8826b5fa4da4ac"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODEL="${1:?usage: reproduce.sh <DiCoW_v3_3_large dir> <work dir>}"
WORK="${2:?usage: reproduce.sh <DiCoW_v3_3_large dir> <work dir>}"
PATCH="$HERE/../whisper-cpp-dicow.patch"

sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
check() {
  if [ "$2" != "$3" ]; then
    echo "$1 is $2, not $3 (revision $MODEL_REVISION)" >&2
    exit 1
  fi
}

check "model-00001-of-00002.safetensors" "$(sha256 "$MODEL/model-00001-of-00002.safetensors")" "$SHARD_1_SHA256"
check "model-00002-of-00002.safetensors" "$(sha256 "$MODEL/model-00002-of-00002.safetensors")" "$SHARD_2_SHA256"
check "config.json" "$(git hash-object "$MODEL/config.json")" "$CONFIG_BLOB"
check "vocab.json" "$(git hash-object "$MODEL/vocab.json")" "$VOCAB_BLOB"
check "whisper-cpp-dicow.patch" "$(sha256 "$PATCH")" "$PATCH_SHA256"

mkdir -p "$WORK"
SRC="$WORK/whisper.cpp"
if [ ! -d "$SRC/.git" ]; then
  git init --quiet "$SRC"
  git -C "$SRC" remote add origin "$WHISPER_REPOSITORY"
  git -C "$SRC" fetch --quiet --depth 1 origin "$WHISPER_REVISION"
  git -C "$SRC" checkout --quiet --detach FETCH_HEAD
fi
check "whisper.cpp" "$(git -C "$SRC" rev-parse HEAD)" "$WHISPER_REVISION"
git -C "$SRC" checkout --quiet -- .
git -C "$SRC" apply --whitespace=nowarn "$PATCH"

cmake -S "$SRC" -B "$WORK/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_BUILD_EXAMPLES=ON \
  -DGGML_NATIVE=OFF -DGGML_METAL=OFF > /dev/null
cmake --build "$WORK/build" --config Release --target whisper-quantize --parallel > /dev/null
QUANTIZE="$WORK/build/bin/whisper-quantize"

F16="$WORK/ggml-dicow-v3.3-large-f16.bin"
python3 -I "$HERE/convert-dicow-to-ggml.py" "$MODEL" "$F16"
for kind in q8_0 q5_0; do
  "$QUANTIZE" "$F16" "$WORK/ggml-dicow-v3.3-large-$kind.bin" "$kind" > /dev/null
done

for kind in f16 q8_0 q5_0; do
  file="$WORK/ggml-dicow-v3.3-large-$kind.bin"
  echo "$(sha256 "$file")  $(stat -f %z "$file")  $(basename "$file")"
done
