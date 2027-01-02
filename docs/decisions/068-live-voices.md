# 068 — Live voices: who is speaking, in the near-live text

Status: Proposed — 2027-01-01. Téo said yes that day to live voices in
Sondine, with Parakeet Ultra, and to a worker of Sondine's own. Amends ADR 019
(« it carries no voices »). Accepted once Téo has seen the screens.

## Context

The near-live text (ADR 019) runs every voice together: one can follow what
is said, not who says it. A study outside the app
(`bench/results/live-voices-2026-12-31.md`) found that the diarizer Sondine
already ships, Nemotron-3-Diarization 99M, follows a meeting as it happens,
and that reading each voice's own turns with the near-live engine gives
26.3 % tcpWER on eight French meetings with Parakeet Ultra (31.5 % with v3),
the right number of voices in all eight, against 17.3 % for the final pass.

`speech` cannot do it: `speech worker` refuses diarization models and `speech
diarize` reads whole files. The streaming diarizer is in the library of the
same archive.

## Decision

- **No new setting.** With « Texte en direct » on and the diarizer's model
  installed (106 MB; it comes with DiCoW), each turn of the live text carries
  its voice, « Voix 1 », « Voix 2 », as unnamed voices do in the final text.
  No name, no recognition. Without the model the live text is ADR 019's, and
  nothing is downloaded by itself.
- **A worker of ours**, `sondine-live` in `Sondine Live.app`
  (`native/live-worker/`): `libspeech.3.dylib` from the pinned archive, its
  sha256 pinned and checked at build, one process, one stream per
  conversation. App Sandbox, the models folder read-only, no network, the
  library and the app signed by one team (library validation). It ends with
  core (stdin), and the startup sweep stops one left by an earlier launch.
- **Whose voices**, by the conversation's kind:

  | Kind          | Given to the diarizer   | The other side                       |
  | ------------- | ----------------------- | ------------------------------------ |
  | Call          | The sound the Mac plays | The microphone is the user (« Moi ») |
  | In the room   | The microphone          | The Mac's sound: text, no voice      |
  | Video, music  | Nothing                 | ADR 019's text                       |
  | Not known yet | Nothing                 | ADR 019's text                       |

  A video that plays for hours never runs it. When the kind changes on the
  way, the new side is heard from what it has not heard (30 min back at
  most) and the text is written again; the old side's voices go. In a
  room, the Mac's own sound stays without voices: nothing tells a
  conversation played there from a video surely enough to run a second stream.

- **Turns replace sentences** as what the small engine reads, on that side
  only. A voice's segments are one turn when under 2 s apart with nobody
  else between them, up to 15 s, or under 0.5 s apart whoever speaks, up to
  10 s. Under 0.2 s they are dropped; a voice that never pauses is cut at
  15 s, at the quietest point of its last 2 s; 0.15 s is read on each side.
  Two voices at once are two turns. The sentence being said shows at once,
  without a voice until one is known.
- **Speech no turn holds** is read, without a voice, from 2 s on. Shorter, it
  is left out: the engine makes up more words there than it finds.
- **The room's own quiet between sentences.** The diarizer hears speech only,
  and 2 s more after each sentence so that its end settles at once. Those 2 s
  are noise as faint as the quietest moment just heard: perfect silence beside
  a room's noise made it take two people for one.
- **Up to eight voices**, the model's own limit. From the ninth person on,
  nobody gets a number of their own: on a montage of fifteen people, two
  thirds of their words came under someone else's number, with nothing to say
  so, a fifth without a voice, and a tenth were not shown. The eight first
  keep theirs.
- **Never late.** The diarizer has a loop of its own. A finished sentence
  waits 4 s for its voices, then is read without them, and written again once
  they come. A worker that crashes or hangs is started again after 5 s, 30 s,
  2 min, then every 10 min.
- **Same conditions** as ADR 019 (power, heat, memory). A dictation stops the
  feeding while it lasts. Annotate's phrases (ADR 065) are heard on the call's
  microphone, which the diarizer never gets: their path is unchanged.
- **After a pause** (battery, heat, a deletion, a crash) the worker is a new
  one that knows nobody. It first hears again the last 5 min whose voices
  are known. A voice takes its old number back when the two agree on at least
  3 s, 60 % of what it says there and half of what the number said; else it
  gets a new one. A number is never given twice.
- **Forgetting.** What the diarizer knows of a voice is in that process's
  memory only. A deletion, a private zone, the end of the conversation or any
  condition that fails ends the process or the stream. No voice print is
  written, on disk or in the database; the live run keeps who spoke when, as
  the final one does, and is deleted with it.
- **The final text replaces everything**, labels included. Live voices are
  labelled `live/v<n>`, whatever the microphone, `live/mic` for the user's in
  a call. They cannot be named, merged or listed in the header: a name
  given there would be lost. Agents are told that while `live` is true the
  text and its voices are approximate (`get_episode`, `search_transcripts`,
  `list_episodes`).
- **The anonymous report** (ADR 042) has nothing new.

## Measures

In the whole app, on an M2 with 16 GB, with Parakeet Ultra
(`bench/results/live-voices-app-2027-01-01.md`):

- **Eight French meetings**: 26.3 % tcpWER, the study's figure, and the right
  number of voices in all eight.
- **Delays**: a word is on screen 2.2 s after it is said, as without voices. The
  written text of a voice comes after 6 s in a meeting (30 s without voices) and
  10 s in an ordinary call (19 to 23 s). The user's own side of a call is unchanged.
- **Cost**: 1.1 W of GPU on a 20 min meeting against 2.5 W without voices, whose long
  sentences are read again and again; 150 MB for the worker. Flat over 87 min.
- **Beside a local video call**: no image lost, no delay in the text. The
  picture is synthetic and both sides are on this Mac.
- **After a pause**, on recordings the rule was not set on: 95.6 % of the speech keeps
  its number, 0.7 % gets a wrong one.

## Consequences

- Who speaks is gained, not accuracy: in an ordinary call the words have 16.6 to
  16.9 % errors, against 16.1 to 16.2 % without voices.
- The next sentence of a person who pauses waits up to 2 s more to be
  written, never to be on screen.
- Past eight people the voices are wrong and nothing says it. To look at again if real
  conversations that large show up.
- What Sondine's speech detector does not hear, on a faint and far microphone, is in
  no text, as before.
- One more process to sign, sandbox and check in the package.
- When speech.cpp streams a diarizer from its own worker, ours can go.
