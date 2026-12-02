# 061 — A call is any app that listens while it plays

Status: Accepted — 2026-12-02. Amends ADR 007 (what a call is) and ADR 020
(which listeners the helper reports).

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
- Episodes already split stay so: closed episodes are never regrouped. The
  far side can be made a conversation (« Type ▸ Conversation »), whose
  voices can then be named.
