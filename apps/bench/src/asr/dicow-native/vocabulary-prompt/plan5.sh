#!/bin/bash
# plan5.sh : the 4 whole SUMM-RE meetings with prompt/3's worker: without words, list a, list b (reversed).
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; P=$DICOW_BENCH_ROOT/dicow-names/venv/bin/python
M=$DICOW_BENCH_ROOT/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin
export TMPDIR=$V/tmp
for K in none a b; do
  until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
  $P $V/scripts/batch.py $V/bin-p3/worker $M $V/jobs/whole-$K.jsonl $V/runs/p3-whole-$K.jsonl
done
echo PLAN5 DONE
