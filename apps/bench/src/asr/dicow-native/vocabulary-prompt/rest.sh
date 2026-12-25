#!/bin/bash
# rest.sh : the plan's runs left after prompt/1 failed its WER bound, the traps' list dropped (inventions are not what fails).
: "${DICOW_BENCH_ROOT:?set it to the bench root, README.md}"
V=$DICOW_BENCH_ROOT/dicow-vocab; Q=$V/scripts/queue.sh
while kill -0 98902 2>/dev/null; do sleep 30; done
CORPORA="trace" $Q a100 100 all; echo A100 DONE
CORPORA="voxen" $Q none none 1; CORPORA="voxen" $Q a50 50 1; echo EN DONE
CORPORA="summre vox" $Q rev50 rev50 0; echo REV DONE
until [ "$(sysctl -n vm.loadavg | awk '{print ($2 < 20)}')" = 1 ]; do sleep 60; done
$DICOW_BENCH_ROOT/dicow-names/venv/bin/python $V/scripts/timing.py $V/runs/timing; echo TIMING DONE
echo REST DONE
