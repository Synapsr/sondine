# DiCoW and the Vocabulary: the user's words as its prompt

The scripts of `bench/results/dicow-vocabulary-prompt-2026-12-24.md`. They
read the requests the names study prepared (`../names`, PR #179: VoxPopuli,
SUMM-RE and its traces, on a disk outside the repository) and write their runs
and lists next to it, never here.

- `stage.mjs`: stages the worker through `apps/desktop/scripts/dicow-worker.mjs`.
- `lists.py`: the lists of 20, 50 and 100 words per request, the reversed 50
  and the traps' 100.
- `jobs.py`, `batch.py`, `queue.sh`: one condition, a batch per corpus, under
  the shared DiCoW lock and a load under 20.
- `plan.sh` (prompt/1), `rest.sh` (what was left of it), `plan2.sh`
  (prompt/2): the runs, in the order they were made.
- `score.py`: the report's measures for a condition against the run without
  words; `lost.py`: requests with under half of today's words;
  `rate-guard.py`: the guard tried on prompt/1 and set aside.
- `timing.py`: time and peak memory by list size, taking turns, two rounds.
