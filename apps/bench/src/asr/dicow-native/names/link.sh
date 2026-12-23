#!/bin/bash
# link.sh WORKER_DIR OUT : links the worker of WORKER_DIR against the pinned, patched whisper.cpp libraries (read only)
set -euo pipefail
WD=$1; O=$2; R=/Volumes/T7/Mac-dev/tmp/dicow-names/tree
T=$R/src; B=$R/build; mkdir -p $O; C=$WD/../worker-common; I="-I$C -I$WD -I$T/include -I$T/ggml/include"
for f in $C/worker-io.c $WD/dicow-turns.c; do clang -std=c17 -O2 -Wall -Wextra -Werror -mmacosx-version-min=27.0 $I -c $f -o $O/$(basename $f).o; done
G=$B/ggml/src; L="$B/src/libwhisper.a $G/libggml.a $G/libggml-cpu.a $G/ggml-metal/libggml-metal.a"
[ -f $G/ggml-blas/libggml-blas.a ] && L="$L $G/ggml-blas/libggml-blas.a"
nice -n 10 clang++ -std=c++17 -O2 -Wall -Wextra -Werror -mmacosx-version-min=27.0 '-DWHISPER_SOURCE_REVISION="2eeeba56e9edd762b4b38467bab96c2517163158"' '-DDICOW_PATCH_SHA256="9864f04ce7e99363591bb9485a7399f76e11317b20c40d51ad6149f71e20bb17"' $I $WD/sondine-dicow-worker.cpp $O/worker-io.c.o $O/dicow-turns.c.o $L $G/libggml-base.a -lz -framework Accelerate -framework CoreFoundation -framework Foundation -framework Metal -framework MetalKit -o $O/worker
cp $B/bin/default.metallib $O/
echo built $O/worker
