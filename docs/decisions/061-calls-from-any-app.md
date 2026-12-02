# 061 — A call is any app that listens while it plays, and keeps its speech

Status: Accepted — 2026-12-02. Amends ADR 007 (what a call is) and ADR 020
(which listeners the helper reports, and dictations during a call).

## Context

Lily (2026-12-02, Discord, 0.15 or 0.16): a Discord call, heard in
earphones, her voice on a USB microphone, gave two episodes: her voice
alone, and the far side as media, whose voices cannot be named. She asked
how to merge them.

The helper took a call only from a short list of call apps (Discord's own
build among them), a call daemon, or a known browser that also played sound.
The microphone is not the cause: a test on the fake hardware with Discord on a
USB microphone, AirPods as default input and output, gives one call, the
microphone following the call to the USB microphone. Any app off the list is
the cause: Discord PTB or Canary, Vesktop, Signal, a game, a browser such as
Zen or Orion. Its microphone use became a `listen` span (ADR 020), its sound
an app track with no call to join: media. The user's voice stayed in person,
or became a dictation when a dictation app listened.

Lily's answers (2026-12-02) then said more: Discord's own app, a Yeti Nano
chosen in Discord, Sondine 0.15.0, and **Parler open** during the call.
Parler is a dictation app by default (ADR 020). On the fake hardware, that
gives one Discord call and Parler's `listen` span apart, as it should; the
split is core's: since `grouping/4`, mic speech in the first 10 min of a
dictation app's listening is a dictation, in a call too. Her voice became
« Dictée · Parler », the call kept the others' voices only. Parler opens the
microphone per dictation (no always-on setting), but its recorder rebuilds
its stream on a route change (earphones put on), which the helper reports
as a new span, so a new 10-min window. Which of these happened on her Mac
is not known; each gives the same two episodes.

## Decision

- **A call is an app that plays sound while it listens**, whatever the app:
  a call goes both ways, a dictation only listens. Call apps (now with
  Discord PTB, Canary and Vesktop) stay calls on their input alone, as call
  daemons do; browsers keep `via: browser` for the same rule.
- **Dictation apps never are**, whatever they play (a sound at the start of
  a dictation), even an app of the call list: core sends the apps the user
  counts as dictation in
  `config.dictationBundleIds` (ADR 020's rule, defaults included), before
  the first connection and again whenever the user changes the rule. A
  browser counted as dictation stays a web call while it plays, as before.
- **A call keeps its speech (`grouping/7`).** During a call, mic speech is a
  dictation only when the dictation app began listening strictly after the
  call began (an app already listening when capture starts is seen with the
  call at one instant: it listened before), and for its first 2 minutes
  then: an app that held the microphone from before gives the call its
  speech, and one that keeps listening gives it back after 2 minutes.
  Listening resumed less than 2 s after the app's last span goes on from
  that span's start: a rebuilt stream opens no new window, in a call or not.
  The call begins at the first span of its rejoined run (`grouping/2`).
  Téo's own use stays as it was: of his 1,061 Hex dictations, 28 started
  during a call and none before one, and 99 % last under 2 minutes
  (`grouping/4`'s Hex during a Discord call).
- **One answer, live or late.** The live grouping and a late region's repair
  ask the same function (`dictatedAppAt`) on the boot's continuous clock,
  with the call's rejoined spans: a wall clock that jumps changes nothing.
  The pass reads calls and listening 11 minutes further back than its
  regions: a run that began before that answers as its true start would
  (past the window, its listening takes no speech; any listening still in
  the window began after such a call), so no run is walked back and no
  column is stored. On 10,000 listening and 10,000 call spans rebuilt every
  10 s, the pass's reads take 0.85 ms (a walk back span by span took 7.5 s).
- No new `via`: such an app is `call-app`. Nothing changes in core's
  grouping: the call joins the microphone and the app's track as for Zoom.

## Cost

The call pass (`updateCalls`: calls, listeners, call-follow) runs on every
change of the process catalog. `CallPassCostTests` times it on the fake
hardware with 100 audio processes in 34 apps, one Discord call and the same
calls under both rules (debug build, Apple silicon, median of six alternated
runs of 5 × 2,000 passes): 95.0 µs per pass before, 95.6 µs after, within the
noise (best 92.7 against 91.5). The set of dictation apps is built once per
`config`. An app that becomes a call costs what any call costs (its
call-follow and `call.seen`): about 10 µs per pass each in the same setting
(three apps more in a call took 88 µs to 118 µs).

## Consequences

- One `call` episode, its voices named as in any call; the call-follow,
  the call's tap priority and the notch's call offer work for these apps too.
- An app that records while it plays (a music app with monitoring, a stream
  with a voice) is taken for a call while both run. A dictation app the user
  has not counted yet, and that plays while it listens, is a call until they
  count it (Settings ▸ Dictées ▸ « Ajouter une app… »).
- A dictation app that holds the microphone from before a call and is used
  during it gives the call that speech; a dictation longer than 2 minutes
  during a call gives the call its end.
- Episodes already split stay so: closed episodes are never regrouped. The
  far side can be made a conversation (« Type ▸ Conversation »), whose
  voices can then be named.
