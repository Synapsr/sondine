#!/bin/bash
# queue.sh NAME SIZE HALF WORKER [args] : one condition, a batch per corpus (the lock is freed between them).
# CORPORA picks the corpora (default: summre vox trace). SIZE may end in nt: the same list without its traps.
set -u
W=/Volumes/T7/Mac-dev/tmp/dicow-names; M=/Volumes/T7/Mac-dev/tmp/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin
NAME=$1; SIZE=$2; HALF=$3; WK=$4; shift 4
export TMPDIR=$W/tmp
for C in ${CORPORA:-summre vox trace}; do
  $W/venv/bin/python $W/scripts/jobs.py $W/jobs/$NAME-$C.jsonl $SIZE $C $HALF > /dev/null
  $W/venv/bin/python $W/scripts/batch.py $W/$WK $M $W/jobs/$NAME-$C.jsonl $W/runs/$NAME-$C.jsonl "$@"
done
