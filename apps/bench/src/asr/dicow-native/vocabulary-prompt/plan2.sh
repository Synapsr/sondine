#!/bin/bash
# plan2.sh : prompt/2 (dicow-vocabulary-prompt-2026-12-24.md), the decisive runs first.
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; Q=$V/scripts/queue.sh; W=$V/bin-p2/worker
while kill -0 35121 2>/dev/null; do sleep 30; done
$Q p2-a20 20 all $W; echo P2-A20 DONE
$Q p2-a50 50 all $W; echo P2-A50 DONE
$Q p2-none none all $W; echo P2-NONE DONE
until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
$DICOW_BENCH_ROOT/dicow-names/venv/bin/python $V/scripts/timing.py $V/runs/timing-p2 bin-p2; echo TIMING DONE
$Q p2-a100 100 all $W; echo P2-A100 DONE
CORPORA="voxen" $Q p2-none none 1 $W; CORPORA="voxen" $Q p2-a50 50 1 $W; echo EN DONE
CORPORA="summre vox" $Q p2-rev50 rev50 0 $W; echo REV DONE
echo PLAN2 DONE
