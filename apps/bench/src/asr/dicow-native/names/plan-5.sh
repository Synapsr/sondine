#!/bin/bash
# plan-5.sh PID : after plan4, B's two settings within reach of the ceiling on the second half; the list without traps;
# the English check; the cost, today and B taking turns; then the repository's own build without a list, every French request.
while kill -0 $1 2>/dev/null; do sleep 30; done
W=/Volumes/T7/Mac-dev/tmp/dicow-names; Q=$W/scripts/queue.sh
$Q boost-3-1-h1 100 1 bin-study2/worker --words boost --words-strength 3 --words-first 1
$Q boost-3-0-h1 100 1 bin-study2/worker --words boost --words-strength 3 --words-first 0
$Q boost-3-1-h1nt 100nt 1 bin-study2/worker --words boost --words-strength 3 --words-first 1
CORPORA=voxen $Q base-en none 1 bin-base/worker
CORPORA=voxen $Q boost-3-1-en 100 1 bin-study2/worker --words boost --words-strength 3 --words-first 1
echo B DONE
$W/venv/bin/python $W/scripts/timing.py $W/runs/timing
echo TIMING DONE
# bin-repo: the worker and metallib of the staged app (scripts/stage.mjs), copied out of the bundle, unsigned, no sandbox.
$Q repo-none none all bin-repo/worker
echo PLAN5 DONE
