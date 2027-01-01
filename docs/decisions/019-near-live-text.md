# 019 — Near-live text

Status: Accepted — 2026-11-08. Amended 2027-01-01: Parakeet Ultra in place
of Parakeet TDT 0.6B v3, offered to whoever has v3, which writes until Ultra
is there (« Parakeet Ultra », below).

## Context

Final transcripts wait for power and two minutes of idle (ADR 016), so a
conversation has no text while it happens, nor for a while after. Téo
(2026-11-08): « Je veux bien qu'on teste en direct, utiliser le petit
modèle, sauf quand je suis sur batterie, mais ça doit être un setting »: a
preview to follow a conversation, not a perfect transcript. Architecture §10
planned near-live text as a provisional run that the final pass replaces;
`publishAnalysis` already had the `asr_live` stage. Parakeet TDT 0.6B v3 was
ADR 018's candidate: FLEURS fr 4.7 %, on Téo's Mac a 0.3 s load and 7.9 s
of French in 0.26 s with token times, through the same speech.cpp worker as
Nemotron; it drops overlapping speech and has no speakers.

## Decision

- **A setting**, Settings ▸ « Texte en direct », off by default
  (`settings` key `live.enabled`). Its model, Parakeet F16 (Ultra since
  2027-01-01, below; 1.26 GB, CC-BY-4.0, pinned URL and sha256), is a catalog artifact with role `live`:
  onboarding and « model ready » only count the `final` one.
- **When**: the setting is on, the model verified, the Mac on power, its
  thermal state nominal or fair, memory pressure normal or warn, and the
  final pass's recovery not blocked. Otherwise the worker exits at once;
  idle, 60 s after its last request. It runs whatever the window shows (§10
  first meant only while an episode is open on screen): text is there when
  Téo looks.
- **What**: every 2 s, the commit cadence, for each episode open in this
  session (then once more when it closes), each _finished_ region slice with
  its roll, merged with a neighbour only where the rolls overlap, minus
  deleted ranges, in pieces of at most 5 min (`planLiveUnits`), once its
  samples are imported. Each unit is sent once and its text cached by its
  exact samples; speech still going waits for its pause. Newest first,
  2 min of audio per tick at most.
- **Publish**: the episode's units so far, echo removed from all of them each
  time (`echo/3`), turns per unit, one label per track (`<trackKey>/live/1`),
  taught spellings applied, as a new `asr_live` run at the generation the
  units were read at (`publishLive`). Refused for an older generation, it
  retries next tick; a superseded or refused live run is deleted, so a long
  call keeps one. The final transcript supersedes it as before; the episode's
  analysis state stays as it was.
- **The sentence being said** (Téo, 2026-11-08: « quelques secondes entre
  le moment où je parle et les premiers résultats »): at each commit (the
  transcriber wakes on every imported one), the newest open slice of an open
  episode, its pre-roll on, up to what is imported, at most its last 30 s, is
  transcribed again and kept in memory only (`live.partial`, for the window,
  not for agents). Today's card and the episode show it under the published
  sentences until the sentence ends and its unit publishes. Words show about
  2 s behind the voice, not after the sentence.
- **Deletions**: any deletion clears the cache and the sentence being said; text read before one is
  dropped, not published, and the database refuses outputs over a tombstone
  anyway. Regrouping that deletes an open episode retires its live run first.
- **Workers**: one worker per model (ADR 016 amended): the check before a
  spawn matches the speech binary _and_ the weights, so Parakeet and Nemotron
  may run together (2 GB beside 17 GB); the startup sweep still stops every
  speech process.
- **Window**: Today opens with each open episode outside media, whatever
  its size so far, as soon as speech starts (refreshed every 4 s): a pulsing
  dot, « À l'écoute… » until text comes, then its last three sentences as
  they publish. `Status.live` (state and a revision bumped per publish)
  makes episodes and searches refetch at once; an episode shows « Texte en
  direct, approximatif : la transcription finale le remplacera. », and Today
  a « Texte en direct » badge on a finished one still waiting for its final
  transcript.

## Parakeet Ultra (amended 2027-01-01)

Parakeet Ultra (Moondream, `moondream/parakeet-ultra`) is Parakeet TDT 0.6B
v3 trained further: the same network, tokenizer, 25 languages and token
times, so the same speech.cpp 0.9.3 worker reads it, in the same memory and
power. On eight French meetings it makes 26.3 % tcpWER where v3 makes
31.5 % (`bench/results/live-voices-2026-12-31.md`, part 3); on FLEURS and on
dictations it is no worse and no slower
(`bench/results/parakeet-ultra-2027-01-01.md`). The maintainer chose it for
live text and dictation the same day.

- **The file**: `Synapsr/parakeet-ultra-speech-cpp-gguf@8315d48`,
  `parakeet-ultra-F16.gguf`, 1 255 370 656 bytes, pinned by sha256,
  CC-BY-4.0. Made from v3's speech.cpp GGUF (sakasegawa's, for its settings,
  vocabulary and mel filterbank) with Ultra's weights in place of v3's; its
  notices name NVIDIA, Moondream and sakasegawa and say what was changed.
  Artifact `parakeet-ultra-f16`, role `live`, engine `parakeet-ultra`.
- **Only Ultra is offered**: v3 stays in the catalog, `replacedBy` Ultra, so
  that whoever has it keeps it working, but no one is offered it, nor an
  import of its file, nor a download kept halfway. A new install sees Ultra.
- **Whoever has v3** keeps live text and dictations on it. Settings offers
  Ultra where the model is shown (« Texte en direct » and the dictation
  model), with one line: v3 writes until then, then its file is erased.
  Nothing downloads without a click. Once Ultra is downloaded and verified,
  the shared worker changes engine without a restart
  (`shareReplaceableEngine`: it waits for the request under way, unloads v3,
  and the next request loads Ultra), so the two are never in memory
  together and there is still one worker; then v3's file is erased
  (1.26 GB freed). An interrupted download, a full disk or a wrong file
  leaves v3 as it was. With both on disk at launch, Ultra runs and v3 is
  erased.
- **A saved dictation model** `parakeet-tdt-0.6b-v3-f16` reads as Ultra's:
  it dictates with Ultra once Ultra is there, with v3 until then. A
  dictation records the model that wrote it, from the engine that answered,
  not the setting; « Refaire » names v3 until Ultra is there.
- **« ⁇ »**: Ultra's tokenizer has no guillemet and writes SentencePiece's
  unknown piece in its place (one turn in 3,594 in the meetings). The engine
  removes it from the text, the tokens and the segments as they come out of
  the worker (`withoutUnknownMarks`), with the space around it, so no text,
  live or dictated, nor its word times, holds one.
- **Identity**: runs made from now record `parakeet-ultra` and Ultra's
  revision; runs made before keep v3's. The anonymous report (ADR 042) names
  no model and does not change.
- **Known limit**: in an episode open at the switch, the units v3 read are
  published again with the next ones under Ultra's identity (the live cache,
  in `live-transcriber.ts`, names the handle's engine when it publishes the
  episode's run); the final transcript replaces that run anyway.

## Consequences

- A sentence's final live text appears about 2–4 s after it ends (0.8 s of
  silence for the end, the next commit, 0.3 s of inference); while it is
  said, its words follow about 2 s behind (the 2 s commits). Below that,
  audio must reach the engine as it comes: a streaming engine (Apple's
  SpeechAnalyzer, Kyutai STT), to be benched if this is not enough.
- Live text is searchable and agents read it, flagged by
  `EpisodeSummary.live`; it carries no voices to name and cannot be edited.
- Not measured yet: Parakeet's peak memory and energy beside Nemotron, and
  speech-to-screen latency in a long multi-track call (the exit criterion).
