#!/bin/bash
# plan.sh : every run of dicow-vocabulary-prompt-2026-12-24.md, in turn.
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; Q=$V/scripts/queue.sh
$Q none none all; echo NONE DONE
$Q a20 20 all; echo A20 DONE
$Q a50 50 all; echo A50 DONE
$Q a100 100 all; echo A100 DONE
CORPORA="voxen" $Q none none 1; CORPORA="voxen" $Q a50 50 1; echo EN DONE
CORPORA="summre vox" $Q rev50 rev50 0; echo REV DONE
$Q trap100 trap100 all; echo TRAP DONE
until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
$DICOW_BENCH_ROOT/dicow-names/venv/bin/python $V/scripts/timing.py $V/runs/timing; echo TIMING DONE
echo PLAN DONE
