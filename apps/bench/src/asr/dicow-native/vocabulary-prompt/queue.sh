#!/bin/bash
# queue.sh NAME LIST HALF [WORKER] : one condition, a batch per corpus (the lock is freed between them), each started
# only while the load average is under 20 (read in the same command). CORPORA picks the corpora (default: summre vox trace).
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
set -u
V=$DICOW_BENCH_ROOT/dicow-vocab; P=$DICOW_BENCH_ROOT/dicow-names/venv/bin/python
M=$DICOW_BENCH_ROOT/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin
NAME=$1; LIST=$2; HALF=$3; WK=${4:-$V/bin-new/worker}
export TMPDIR=$V/tmp
for C in ${CORPORA:-summre vox trace}; do
  until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
  $P $V/scripts/jobs.py $V/jobs/$NAME-$C.jsonl $LIST $C $HALF > /dev/null
  $P $V/scripts/batch.py $WK $M $V/jobs/$NAME-$C.jsonl $V/runs/$NAME-$C.jsonl
done
