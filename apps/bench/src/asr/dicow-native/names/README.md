# DiCoW and the user's words: the study's scripts

The scripts of `bench/results/dicow-names-2026-12-23.md`, as they ran. They
ran from a work directory outside the repository
(`/Volumes/T7/Mac-dev/tmp/dicow-names`, its `scripts/` folder, under the older
names in parentheses below), which holds the data, the runs and a Python venv
(pyarrow, soundfile, numpy, meeteval). Paths in them name that directory: set
it to yours before running them. No audio, transcript or list is in the
repository.

- `prepare-voxpopuli.py` (`prep_vox.py`): VoxPopuli cuts that hold a rare
  name, as PCM, and their manifest and halves.
- `prepare-lists.py` (`prep_lists.py`): every request and its lists of 20,
  100 and 500 words (names spoken, traps, others).
- `phonetic-keys.cpp`, `phonetic-keys.mts` (`ptest/keys.*`): the worker's
  `phonetic-fr/2` key against the app's, word for word.
- `link.sh`: the study's worker linked against a patched whisper.cpp tree;
  `stage.mjs`: the worker built through `apps/desktop/scripts/dicow-worker.mjs`
  itself, unsigned (never run it sandboxed under Sondine's identifiers).
- `jobs.py`, `batch.py`, `queue.sh`, `plan-3.sh` to `plan-5.sh`: the runs,
  one worker process per corpus under the shared DiCoW lock and `nice`.
- `base-vocabulary.py`, `vocabulary.mts`: today followed by `sondine-readable`
  and `vocabulary/4`. `vocabulary.mts` imports `@sondine/core`, whose
  imports have no extension: the study ran it on a copy of
  `packages/core/src/text` with `.ts` imports.
- `score.py`, `brief.py`: the measures, against today. `missed.py`: the names
  today misses and whether C can see them. `vocabulary-kinds.py`: the words
  `vocabulary/4` replaced with a trap, by their place. `timing.py`: the cost,
  today and B taking turns. `identity.py`: whether a run's output is
  today's, member for member.
