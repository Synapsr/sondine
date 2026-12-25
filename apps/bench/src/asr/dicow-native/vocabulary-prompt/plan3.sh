#!/bin/bash
# plan3.sh : prompt/3 (two more guards), 20 words, then the check without words, then time.
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; Q=$V/scripts/queue.sh; W=$V/bin-p3/worker
$Q p3-a20 20 all $W; echo P3-A20 DONE
$Q p3-none none all $W; echo P3-NONE DONE
until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
$DICOW_BENCH_ROOT/dicow-names/venv/bin/python $V/scripts/timing.py $V/runs/timing-p3 bin-p3; echo TIMING DONE
echo PLAN3 DONE
