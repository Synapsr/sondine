#!/bin/bash
while kill -0 $1 2>/dev/null; do sleep 30; done
Q=/Volumes/T7/Mac-dev/tmp/dicow-names/scripts/queue.sh
$Q check500 500 all bin-study2/worker --words check --words-strength 1e9
echo CHECK DONE
$Q prompt100-h0 100 0 bin-study1/worker --words prompt
echo PROMPT DONE
$Q sentence100-h0 100 0 bin-study2/worker --words sentence
$Q boost-3-0 100 0 bin-study2/worker --words boost --words-strength 3 --words-first 0
$Q boost-5-0 100 0 bin-study2/worker --words boost --words-strength 5 --words-first 0
$Q boost-3-1 100 0 bin-study2/worker --words boost --words-strength 3 --words-first 1
echo PLAN3 DONE
