#!/bin/bash
# plan6.sh : prompt/4 (speech no line covers), after plan5: the 9 known cases, the whole meetings with list a and b,
# every French request with 20 words, the check without words, then time.
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; P=$DICOW_BENCH_ROOT/dicow-names/venv/bin/python; Q=$V/scripts/queue.sh; W=$V/bin-p4/worker
M=$DICOW_BENCH_ROOT/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin
export TMPDIR=$V/tmp
while kill -0 $(cat $V/plan5.pid) 2>/dev/null; do sleep 30; done
batch() { until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done; $P $V/scripts/batch.py $W $M "$@"; }
batch $V/jobs/smoke3.jsonl $V/runs/smoke4.jsonl
for K in a b; do batch $V/jobs/whole-$K.jsonl $V/runs/p4-whole-$K.jsonl; done; echo P4-WHOLE DONE
$Q p4-a20 20 all $W; echo P4-A20 DONE
$Q p4-none none all $W; echo P4-NONE DONE
until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
$P $V/scripts/timing.py $V/runs/timing-p4 bin-p4; echo TIMING DONE
echo PLAN6 DONE
