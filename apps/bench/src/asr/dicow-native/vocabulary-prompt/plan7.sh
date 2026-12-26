#!/bin/bash
# plan7.sh : time on whole meetings, prompt/4's worker, without words and with list a taking turns (none, a, a, none)
# so that the machine's drift falls on both, on 007a_ECRH and 024c_EBPH; after plan6.
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; P=$DICOW_BENCH_ROOT/dicow-names/venv/bin/python; W=$V/bin-p4/worker
M=$DICOW_BENCH_ROOT/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin
export TMPDIR=$V/tmp; O=$V/runs/timing-whole; mkdir -p $O
while kill -0 $(cat $V/plan6.pid) 2>/dev/null; do sleep 30; done
for m in 007a_ECRH 024c_EBPH; do
  for k in none a; do grep "\"whole:$m\"" $V/jobs/whole-$k.jsonl > $O/jobs-$m-$k.jsonl; done
  n=0
  for k in none a a none; do
    n=$((n + 1))
    until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
    $P $V/scripts/batch.py $W $M $O/jobs-$m-$k.jsonl $O/$m-$n-$k.jsonl
  done
done
echo PLAN7 DONE
