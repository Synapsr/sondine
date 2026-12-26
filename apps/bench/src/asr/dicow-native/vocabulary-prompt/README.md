# DiCoW and the Vocabulary: the user's words as its prompt

The scripts of `bench/results/dicow-vocabulary-prompt-2026-12-24.md`. They
read the requests the names study prepared (`../names`, PR #179: VoxPopuli,
SUMM-RE and its traces, on a disk outside the repository) and write their runs
and lists next to it, never here.

Every script finds that disk through one variable, `DICOW_BENCH_ROOT`, the
folder that holds:

- `dicow-names/`: the names study's requests (`data/requests.json`), its runs
  and its Python (`venv/`);
- `dicow-mac-bench/models/ggml/`: the DiCoW model;
- `dicow-readable/`: DiCoW's `hf-src/tokenizer.json` and a Python with
  `tokenizers` and `soundfile` (`venv/`), and FLEURS `data/fleurs/ja_jp`;
- `dicow-vocab/`: this study's lists, jobs, runs, scores and staged workers;
  the scripts run from a copy in `dicow-vocab/scripts/`;
- `dicow-gpu.lock`: the lock every DiCoW run on the machine shares.

```bash
export DICOW_BENCH_ROOT=/path/to/bench
cp apps/bench/src/asr/dicow-native/vocabulary-prompt/* "$DICOW_BENCH_ROOT/dicow-vocab/scripts/"
```

- `stage.mjs`: stages the worker through `apps/desktop/scripts/dicow-worker.mjs`.
- `lists.py`: the lists of 20, 50 and 100 words per request, the reversed 50
  and the traps' 100.
- `jobs.py`, `batch.py`, `queue.sh`: one condition, a batch per corpus, under
  the shared DiCoW lock and a load under 20.
- `plan.sh` (prompt/1), `rest.sh` (what was left of it), `plan2.sh`
  (prompt/2), `plan3.sh` (prompt/3), `plan6.sh` (prompt/4) and `plan7.sh`
  (time on whole meetings): the runs, in the order they were made.
- `prepare-ja.py`, `plan-ja.sh`, `score-ja.py`: Japanese (FLEURS ja_jp, 120
  utterances), prompt/3's guards on a language without spaces.
- `prepare-whole.py`, `plan5.sh`, `whole.py`: 4 SUMM-RE meetings sent whole,
  without words and with a list in two orders; `uncovered.py`: speech no
  line covers, and the loss against the run without words.
- `score.py`: the report's measures for a condition against the run without
  words; `lost.py`: requests with under half of today's words;
  `rate-guard.py`: the guard tried on prompt/1 and set aside; `table.py`: the
  report's tables from the scores.
- `timing.py`: time and peak memory by list size, taking turns, two rounds.
