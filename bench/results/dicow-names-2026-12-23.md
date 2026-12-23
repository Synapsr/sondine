# DiCoW and the user's words: given while it transcribes

DiCoW writes names it does not know as it hears them: a product's name
under several spellings, or a common word that sounds the same. The
Vocabulary (ADR 046) only acts after it, on words written with a capital.
This study asks what giving DiCoW the list **while it transcribes** gains
in names, what it invents, and what it costs the rest of the text. A study,
not a feature: nothing in the app changes. This method and the rule of
choice were written and committed before any figure.

## What exists

- **A prompt** before `<|startoftranscript|>` (`<|startofprev|>` and text) is
  Whisper's own way of being told words. It biases without training, but a
  bare list of entities can make the model hallucinate on hard audio
  ([CB-Whisper, LREC 2024](https://aclanthology.org/2024.lrec-main.262.pdf)),
  and textual prompts often hurt Whisper more than they help
  ([Do Prompts Really Prompt?, 2024](https://arxiv.org/abs/2406.05806)).
  DiCoW was fine-tuned without prompts; one try of a punctuated prompt on 5
  cuts had already spoiled a word.
- **A tree of the words** whose tokens get a bonus while a hypothesis follows
  them, the bonus taken back if it leaves the tree unfinished: shallow fusion
  over a prefix tree, in beam search
  ([TCPGen for Whisper, 2023](https://arxiv.org/abs/2306.01942);
  [zero-shot trie biasing, 2025](https://arxiv.org/abs/2508.17796)).
- **Checking a candidate against the audio** (forced decoding of two
  spellings on the same encoder output) is the verification step of
  keyword spotting; we found no study of it as a correction for Whisper.

## The methods

Same cuts, same build (whisper.cpp v1.8.3, Sondine's patch, `Q8_0`), the
worker run outside any sandbox, one request at a time, under the shared
DiCoW lock and `nice`. The words go to the worker as a member of the
`transcribe` message, `words`: one capability of the engine contract, never
a model's name. DiCoW writes lower case without punctuation, so the words
are given in lower case, accents kept.

0. **Today**, and today followed by `vocabulary/4` as the app runs it
   (capitals and punctuation by `sondine-readable`, then the rule), with the
   list as Vocabulary words, no heard forms.
1. **A, prompt**: `<|startofprev|>` then the words, `carry_initial_prompt`,
   on every window, nothing of the window before (`n_max_text_ctx` exactly the
   prompt's length). Two forms: the bare list (words separated by spaces), and
   a sentence without punctuation (« on parle ici de x y et z »). whisper.cpp
   keeps at most 223 prompt tokens: a longer list loses its first words.
2. **B, boost while decoding**: a tree of each word's tokens (with and without
   the leading space). At each step of a voice's greedy decoding, the tokens
   that continue a word of the list from where the current word stands get
   `+λ` on their logits; the first token of a word `+λ₀`. No bonus once a word
   is complete. **Greedy**: there is no beam today, so a bonus cannot be taken
   back once its token is chosen. The worker counts the words that entered
   the tree under a bonus and left it unfinished (« broken words »), and they
   are scored as errors like any other. λ and λ₀ are set on the first half.
3. **C, second opinion in place**: the text is decoded as today. Where words
   of a segment (one to three in a row) sound like a word of the list (same
   `phonetic-fr/2` key, or one edit apart on a key of five sounds or more,
   same first sound), lower case included, the worker encodes that window
   again for that voice (same STNO mask, same offset) and decodes both
   spellings after the same prefix (the window's tokens up to there), each
   followed by the token that came after. It replaces the words only when
   the list's spelling is more probable by at least `τ` nats. The rest of the
   text does not move: same tokens, same times; the replaced words take the
   span of the ones they replace. τ is set on the first half.
4. **D, a combination**, only if the figures call for it.

## Data

Public, licences that allow commercial use, cut and scored outside the
repository (`/Volumes/T7`). No private name anywhere: the names are those of
the public recordings.

- **Names spoken**: VoxPopuli French (European Parliament, CC0), test and
  validation. A name is a word written with a capital mid-sentence in
  `raw_text` and never in lower case in either split, in at most three cuts
  (« Šefčovič », « Frontex », « Omarjee »…). Every cut that holds one, whole.
- **Conversation, no listed word spoken**: SUMM-RE test (CC BY-SA 4.0, 8
  meetings, the diarizer's turns as the app gets them), in 5-minute slices.
- **Short traces**: turns under 1.5 s cut from the same meetings, one request
  each, as the app sends a short recording.
- **English control** (after French): VoxPopuli English test (CC0), cuts that
  hold a name, chosen as for French.

**The lists.** Each request gets a list of 20, 100 or 500 words, the smaller
inside the larger, made of:

- the names spoken in the cut (VoxPopuli only);
- **traps**, chosen to be heard: a real name or a product-like spelling that
  sounds like a common word **spoken in that request** (« ryan » for « rien »,
  « louez » for « loué »): names of the VoxPopuli splits, French and English, sharing a
  `phonetic-fr/2` key with a word of the reference,
  then spellings of the reference's own words that keep their key (« kalm »
  for « calme »). A quarter of the list at most;
- **others**: names of other cuts, never spoken in this one.

A trap list built from the reference is much denser in look-alikes than a
user's own list: the invented names per hour measured here are a pessimistic
bound.

**The halves.** VoxPopuli by speaker (a cut without a speaker id by its
session), SUMM-RE by meeting, the traces with their meeting. λ, λ₀ and τ are
set on the first half; every figure given is the second half's.

## Measures

- **Names found**: occurrences of a listed name in the reference that the
  output writes exactly (case aside, accents counted), over the occurrences
  spoken; also on the names today misses.
- **Names invented**: occurrences of a listed word in the output beyond those
  in the reference, per hour of audio, apart for traps and others, and per
  100 short traces. **This is the measure that decides.**
- **The rest of the text**: WER outside the list's words (alignment of the
  whole output, errors on reference words not in the list and insertions not
  in the list), tcpWER on the meetings (meeteval, 5 s collar), the voice of
  each word against today's, word start times against the reference's
  (median error), the loop guard's events, the language chosen.
- **Cost**: time of the request and peak memory, lists of 20, 100 and 500.
- **By length**: whole cuts and slices apart from traces under 1.5 s.

## The rule of choice

On the second half, list of 100:

1. **Eligible** only if, against today on the same requests:
   - at most **1 name invented per hour** of conversation more (traps and
     others together), and at most **1 per 100 short traces** more;
   - WER outside names worse by at most 0.5 point, tcpWER by at most 0.5
     point, the median word time moved by at most 10 ms, at least 99 % of
     the words with the same voice, and no more than 1 loop event per hour
     more;
   - at most 15 % more time on the meetings' slices and 100 MB more memory.
2. Among the eligible, the most names found. Within 2 points of each other,
   the cheaper one.
3. It is **worth it** only if it finds at least **10 points** more of the
   names spoken than today followed by `vocabulary/4`. Otherwise the answer is
   that none is.

**Early stop** (added 2026-12-23, before any figure of A, B or C, to spare
the GPU). Every variant runs first on the first half with the list of 100.
One that already invents more than 5 times the ceiling of rule 1 there (more
than 5 names per hour of conversation, or 5 per 100 short traces, beyond
today) is noted « not eligible », and neither its other sizes nor the second
half are run. The figures it got are given as they are.

A and B change the decoding, so the language and the loop guard can move;
C changes only the words it replaces, so the language cannot.
