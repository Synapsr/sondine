#!/bin/bash
# plan-4.sh PID : after plan3, B's grid widened on half 0 (the first three settings barely moved the text).
while kill -0 $1 2>/dev/null; do sleep 30; done
Q=/Volumes/T7/Mac-dev/tmp/dicow-names/scripts/queue.sh
$Q boost-8-0 100 0 bin-study2/worker --words boost --words-strength 8 --words-first 0
$Q boost-5-2 100 0 bin-study2/worker --words boost --words-strength 5 --words-first 2
$Q boost-8-3 100 0 bin-study2/worker --words boost --words-strength 8 --words-first 3
echo PLAN4 DONE
