#!/bin/bash
# plan-ja.sh : Japanese (FLEURS ja_jp, 120 utterances), prompt/3's worker, without words and with 20, after plan3.
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; P=$DICOW_BENCH_ROOT/dicow-names/venv/bin/python
M=$DICOW_BENCH_ROOT/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin
export TMPDIR=$V/tmp
while kill -0 $(cat $V/plan3.pid) 2>/dev/null; do sleep 30; done
for K in none 20; do
  until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
  $P $V/scripts/batch.py $V/bin-p3/worker $M $V/jobs/ja-$K.jsonl $V/runs/p3-ja-$K.jsonl
done
echo JA DONE
