# 004 — Capture, sources, and app attribution

Status: Proposed — 2026-11-02; app attribution replaced by ADR 026 (a tap per
app playing sound, 2026-11-09); the spool's group commit amended 2026-12-28;
recovery at start amended 2026-12-28

## Context

Téo wants every source handled well: several input devices, internal audio,
and the app each piece of internal audio came from. The prototype used one
global tap and AVAudioEngine, polled discovery, had no route-change handling,
and faked the system-audio permission state. A read-only probe on Téo's Mac
(macOS 27.0.1) showed seven `com.apple.WebKit.GPU` processes, one per WebKit
host app, all with ppid 1. Reviews measured that each HAL property read costs
about 90 µs of coreaudiod CPU, so a 1 Hz scan of 53 process objects costs
about 1.4 % of a core outside Sondine's own processes.

## Decision

- Release 1 targets macOS 27 (the only tested OS); lowering the floor needs
  a test lane.
- Track model `input:<deviceUID>`, `app:<bundleID>`, `system:other`, with track
  runs, capture epochs, and recorded clock anchors.
- Listener-driven discovery, no periodic scan; process incarnations keep
  their mapping evidence and confidence.
- Attribution by one ordered decision list (call app, single active process,
  speech with several candidates, otherwise ambiguous); make-before-break tap
  transitions with canonical ownership intervals; mixed intervals stay
  ambiguous. Replaced by ADR 026: every app playing gets its own tap, and
  `system:other` keeps the rest only while it plays.
- One active mic: pinned is a hard override; automatic mode follows a
  validated call device, then an allowlisted default. Bluetooth mics only
  through call-follow or explicit consent.
- Full-signal spool (24 h / 4 GiB) committed every 2 s with CRC and manifest;
  speech regions and VAD-rejected gated audio outlive it. A gap does not
  commit: what lies between gaps is committed together (« Group commit »,
  amended 2026-12-28).
- Echo handled as evidence: route prior, envelope correlation, word-level
  dedup, a self-playback reference; Voice Processing I/O rejected. Built for
  Sondine's own playback by ADR 035 (its reference and envelope correlation),
  for played tracks by word evidence (`echo/3`, architecture §3).
- Permissions: status separate from stream health; system audio
  `granted-verified` only after a non-zero tap sample; a denial ends the run
  until access is back.
- Power: sleep allowed except during in-person speech on the mic.

## Consequences

- Two private SPIs (responsible process, TCC preflight) can break on an OS
  update; behavioural checks back them up.
- Tap zero-stalls are handled by an always-on watchdog, rate limited: 15 s of
  exact zeros while output runs in scope that the tap has not heard since the
  latest output start of a process still playing, or 3 s within 30 s of a
  route or rate change until the tap hears something. Apps keep their output
  open in silence after a sound (T3 Code, a Chromium app, for 31 s, measured
  2026-11-04), so zeros after a signal are not a stall. Accepted: a tap that
  goes silent mid-playback with no event is caught at the next output start;
  a tap opened or rerouted while an app holds silent output is rebuilt once.
- A track whose device stops calling back is restarted after 5 s without an
  IO cycle, then with a doubling wait up to 5 min. The built-in microphone
  stopped calling back when AirPods connected (2026-11-09) and recorded
  nothing for 1 h 38 until Sondine restarted.
- A fake HAL behind a protocol makes the policy testable without hardware.
- Website or tab is never inferred: the browser reports the tab that plays,
  through Sondine's extension, while the user allows it (ADR 023).

## Measured (M0)

- Listener reliability, 2026-11-04, macOS 27.0.1 (26A434), `sondine-audio
  self-test listeners --rounds 50`: no missed notification. The process
  object list notified every `afplay` arrival (52 ms p50 after the spawn) and
  departure; the device list every private aggregate added or removed
  (6.7 ms p50, 13 ms max). A process's `IsRunningOutput` listener never fired
  (0 of 150 output starts and stops) while its `Devices` listeners fired on
  every one, the stop within 50 ms. Decision: discovery stays listener-driven
  with no scan; the process catalog listens to `IsRunningInput`,
  `IsRunningOutput` and both `Devices` scopes and re-reads both flags on any
  of them. The self-test is the regression check for a new macOS.
  `IsRunningInput` was not measured (an input process needs a microphone
  grant).
- Apps keep output open in silence after a sound: T3 Code (Chromium) 31 s,
  `AVAudioPlayer` 2.1 s after `stop()`.
- Full disk, 2026-11-04, a 48 MB APFS image, development build on the fake
  HAL: the helper reports the outage once per track (`disk.full`), retries
  every 10 s, writes one gap record per attempt, and reports `spool.resumed`
  only once a block is stored again; the menu bar says the disk is full
  meanwhile. After 45 s full, each track had 48 s of `disk_full` gaps, equal
  to its missing samples. A disk that stays full until the run closes leaves
  its last gaps after the last commit: core reads them from the manifest when
  the run closes, and records what no record covers as an `unrecorded` gap.
  When the disk is full to the last byte, core's writes fail too (repaired
  from the manifests at the next commit), and a core that restarts cannot
  open its database: main then shows the disk as full rather than a crash
  loop. After space came back, the last session's runs were covered to the
  sample (chunks plus gaps equal each run's length). Electron cannot create
  its single-instance lock on a full volume, so Sondine does not start at all
  while the system volume is full (architecture §16).
- Removing a listener from an object Core Audio already dropped logged "no
  object with given ID" (4 lines per exiting process, 32 in 95 min); the
  helper now discards those listeners. Remaining noise: a process that exits
  between the list read and its listeners logs 4 `HasProperty` errors (about
  twice in 25 min).
- Taps, 2026-11-04, second Mac (M2 Air 16 GB, macOS 27.0.1), `scripts/
  tap-probe-app.sh` with its own system-audio grant: eight `afplay` players on
  a -70 dBFS tone, 0 to 8 process taps, 55 s per configuration, two runs.
  coreaudiod's CPU with the players and no tap was 22.3 % of a core; the
  first tap added about 1.5 points, eight taps 6.5 (shared) to 7.4 (separate),
  with a few points of noise between configurations. One aggregate for all
  taps cost coreaudiod no more than one aggregate per tap, and cost the
  capturing process 1.5 to 2.8 times less (8 taps: 0.29 % against 0.82 %, one
  IOProc instead of eight). Decision then: app taps share one aggregate,
  rebuilt make-before-break when the set changes, and stay rare. ADR 026
  chose one aggregate per tap instead (a tap starts and stops alone) and a
  tap per app playing, with no tap at all in silence.
- Permission reset, 2026-11-05, second Mac, signed build: `tccutil reset`
  of the microphone, then of system audio, three minutes apart, while
  capturing. The microphone run kept its signal (room noise at -52 to -56
  dBFS per minute, as before) with no gap: a reset does not stop a running
  stream. The status read `not-determined` and the verified state stayed, so
  Sondine said nothing. The system track carried digital silence all night
  (nothing played), so it tells nothing. Nothing ended a run on a denial
  either. Decision: a `denied` or `restricted` status ends the run with the
  `permission` reason (stored as `permission_revoked`), and capture starts
  again once access is back.
- Access turned off and on in System Settings, 2026-11-05, Téo's Mac
  (MacBook Air M5, macOS 27.0.1), signed build, while capturing; the
  helper's own Core Audio log and tccd's log show each step. Microphone:
  turning access off, and on again, each made macOS quit Sondine and open it
  again. The helper stopped both tracks in a clean shutdown; the new
  instance read `denied` at launch and opened no microphone run while
  system audio went on, then opened the microphone at the launch that
  followed the grant. System audio: macOS offered to quit later, and
  Sondine kept running. macOS did not stop the tap: it ran until the next
  health tick read `denied` 24 s later and stopped it, and a new tap started
  14 s after access came back. What the tap delivered in those 24 s is not
  known. Consequence: on macOS 27 the `permission_revoked` path only serves system
  audio; up to one health tick of system audio is recorded after access is
  withdrawn (architecture §16).
- Lid sleep, 2026-11-05, Téo's Mac, on battery, signed build, from the
  helper's Core Audio log and `pmset -g log`: the helper stopped the
  microphone and the tap 5 s before the clamshell sleep, no IO ran during
  the six dark wakes of the next 63 min, and both started again 3.4 s after
  the lid opened.

## Group commit (amended 2026-12-28)

On the maintainer's Mac, the microphone (96 kHz, blocks of 4,096 frames, 43 ms)
lost 11 to 70 s of sound in a minute or two after a wake from hibernation or
under a load of 48 to 73: 35 to 128 `ring_overflow` gaps each time, median
128 to 256 ms, with most often one single 43 ms block recorded between two
gaps. Not new: 0.29.0 and before did the same.

**Why.** The spool committed at every gap (`markGap` flushed what was
pending): a write, a `fsync` of the PCM file, a `fsync` of the manifest. Once
the drain was behind and the ring full, the drain freed one block at a time
and the IO put one block back in its place, so every block drained came after
a gap, and each 43 ms block cost two `fsync`s. With `fsync`s slower than about
21 ms each (a busy disk: 18.6 GB of swap, core's retention passes taking 8 to
12 s), the drain stayed at one block per commit, and each commit's wait made
the next gap. It lasted until the disk was fast again. At 48 kHz (85 ms
blocks) it takes `fsync`s twice as slow, which is why the taps were spared. A
stall alone (12 s) loses one gap and catches up; a slow disk alone, up to 1 s
a `fsync`, loses nothing: the loop needs a full ring and a disk that is slow,
both at once.

**Decided**:

- A gap does not commit. Pending audio is a list of segments, one per stretch
  between gaps. A commit is due once 2 s of run time, audio and gaps together,
  has passed since the first pending sample, so heard sound never waits longer
  in memory than it did. A pause, an epoch, a close (shutdown) and a file's end
  commit every segment, as before.
- The group commit writes every segment's bytes in one PCM write and one
  `fsync`, then each segment's records (the gaps before it, its commit, the
  envelope frames and regions that would have gone with it) in one manifest
  write and one `fsync`. Same records, same events per segment, in the same
  order: core and recovery read it unchanged
  (`packages/protocol/fixtures/spool/grouped-commit.jsonl`, imported by
  `spool-reconciler.test.ts`). A group never spans two files.
- A failure in a group commits nothing: the PCM file is cut back to its last
  commit, the outage starts at the group's first segment, the gaps inside it
  are not written (the outage's gap covers them), and the retry is unchanged.
- A crash keeps the group's complete commit records (each verified by its
  CRC) and cuts the rest, as for one commit. A crash after the PCM write and
  before the first record of the gap that follows a kept commit records the
  loss from the last record kept, for the bytes found, as a single commit
  would: the samples after it were never imported, and core closes the run
  there (tested at every byte of a group's records).
- A hold silences every pending segment from its start, and the envelope
  frames with them; the ring's blocks after it are cut as before.
- Core writes one local span, `capture.ring-behind`, when a health window
  shows a track's ring more than 1 s behind: the track's kind, the high
  water, the worst `spool-fsync` and `manifest-fsync`, the ring's overflows
  and dropped samples. Only in `diagnostics/spans.jsonl`; no app or device
  name, nothing in the anonymous report.
- Not done: raising the drain's priority while it is behind, which is not
  measured yet. A drain starved of CPU still loses what the ring cannot hold,
  as one gap per overrun, but it no longer loses more once it gets the CPU
  back.

**Measured** (`ring-overflow-bench-tests.swift`, opt-in `SONDINE_BENCH_RING=1`:
the fake HAL on a clock driven by hand, the drain every 256 ms, each `fsync`
costing virtual time while the IO goes on). A drain starved for 30 s (about
120 ms a block) fills the ring; then 120 s of a disk whose `fsync` takes the
time below; then 60 s of a fast disk. Sound lost in the 120 s:

| `fsync` | 96 kHz before       | 96 kHz after   | 48 kHz before | 48 kHz after |
| ------- | ------------------- | -------------- | ------------- | ------------ |
| 25 ms   | 1.9 s (44 gaps)     | 0              | 0             | 0            |
| 40 ms   | 18.8 s (441 gaps)   | 43 ms (1 gap)  | 0             | 0            |
| 60 ms   | 78.8 s (1,020 gaps) | 85 ms (1 gap)  | 0             | 0            |
| 100 ms  | 120.4 s (765 gaps)  | 171 ms (1 gap) | 0             | 0            |
| 150 ms  | 131.2 s (510 gaps)  | 0              | 0             | 0            |

Before, at 150 ms, the gaps had the maintainer's shape: median 256 ms, 43 ms
kept between two, and 1,022 `fsync`s in the 120 s; after, 152. On the
runner (M2, 16 GB, a debug build, load about 26), a 43 ms block at 96 kHz
costs 0.3 ms to drain without its syncs, and a drain catching up through a gap
before every block syncs 0.17 times a block instead of 2.00.

At rest, nothing changes (the path without a gap is the same):
`sondine-audio` release on the fake hardware, no client load, 120 s after
10 s to settle, two runs each (`helper-latency-bench.test.ts`,
`SONDINE_BENCH_IDLE=120`): 0.89 and 1.09 s of CPU before, 0.81 and 0.82 s
after, 0.6 to 0.8 %, 11 MB both, no idle wakeup reported by `top` either way;
62 `fsync`s a minute for one track, before and after.

## Recovery at start (amended 2026-12-28)

On the maintainer's Mac, opening the 0.30.1 candidate, the microphone started
67 s after the app: 44 s of CPU in the helper, and core lost `helper.session`
11 times meanwhile (its `hello` waits 5 s; the helper answers it on the
engine's queue, after recovery). The previous start, two days before, took
about 31 s: the cost grew with use. Nothing was recorded in that time.

**Why.** Recovery read and decoded in full the newest manifest of every run in
the spool, before any device started. Retention unlinks the PCM of old runs
and keeps their manifests (ADR 016): on that Mac 23,354 manifests (2.7 GB) in
18,823 runs, 18,823 decoded at each start (784 MB), of which 89 (5 MB) still
had their PCM. For the others recovery parsed everything and then changed
nothing (`missingData`). The profile of a generated spool of the same shape:
95 % of the helper's samples in `JSONDecoder` on manifest lines.

**Decided**:

- A run folder that holds no PCM file is not opened. A header names a sibling
  `.pcm` (validated), so without one recovery has nothing to cut or journal:
  a torn last line, a header cut mid-line, a header whose PCM was never
  created (a crash between the two files), a retention pass interrupted after
  an unlink all ended as `unreadable`, `missingData` or an intact file with no
  commit, unchanged. A crash after the PCM's creation and before its first
  commit leaves the PCM, and its bytes are cut as before. A folder that still
  holds an older PCM file while its newest is gone (retention unlinked them in
  that order) is read as before.
- `report.lostSamples`, the « samples were lost » of the `spool.recovered`
  warning, counts only what repairs cut: a `missingData` file's samples were
  unlinked by retention, not lost.
- A run folder that holds manifests and no PCM, unchanged for 10 minutes, is
  named in `<spool>/.runs-without-pcm` and not listed again: no writer adds a
  file to the folder of a run that ended (a run's folder is its run id), and
  the 10 minutes keep out a folder a helper still quitting could be opening.
  The file is written atomically and only read by recovery; core's walkers
  skip files at the spool's root. Missing, from another version, or naming a
  folder gone since: a full walk, and it is written again.
- A file still holding its PCM is checksummed until two boots have found it
  intact. The CRCs catch what a power cut lost after `fsync` (blocks the drive
  never wrote): a process crash cannot fail them, and once a boot after the
  last write read the file back from the disk, intact, no later check can find
  less. Recovery marks an intact file (`app.sondine.spool-verified` extended
  attribute on the PCM: the boot session, both files' size and modification
  time, the manifest's name, the commits it kept). While both stamps match, a
  mark of this boot spares the whole file; a mark of an earlier boot gets one
  more check, after which the file is settled for good. Any change to either
  file (a repair, a tail, a torn line) is a full check. A mark that is lost
  costs one check; setting it leaves the modification time alone.
- Unchanged: every guarantee above (the gap synced before any cut, crash at
  any step finished by the next run, idempotence), the files of a run before
  its newest (complete when the writer rotated), and the order: recovery still
  runs on the engine's queue before the devices start. With the start bounded,
  core's 5 s `hello` no longer runs out, so the session is not lost, the
  helper is not shown as disconnected, and a dictation asked at start is
  answered once recovery ends (`ready` under 0.2 s here).

**Measured** (`sondine-bench capture-start run`, generated spools: 89 runs
with 2.1 MB of seeded noise each, a quarter of the runs with an earlier
10 min file, manifests about 115 KB on average; release `sondine-audio`, fake
hardware, from spawn to the first drained microphone block; each spool in an
APFS disk image on an external USB SSD, detached and attached again before
each cold start; median of three, load under 20):

| old runs | before, cold | before, warm | after, cold | after, warm | helper CPU before → after |
| -------: | -----------: | -----------: | ----------: | ----------: | ------------------------: |
|        0 |        1.0 s |        0.5 s |      0.36 s |      0.37 s |             0.25 → 0.03 s |
|    5,000 |       13.0 s |       10.2 s |      0.43 s |      0.40 s |             10.2 → 0.06 s |
|   20,000 |       50.1 s |       49.4 s |      0.45 s |      0.40 s |             40.1 → 0.08 s |

The first start after the update checks every live file and lists every
folder once: 1.5, 1.3 and 2.1 s cold. The first start after a reboot checks
the live files marked in the previous boot once more: at most the first
start's cost at 0 old runs, 1.5 s here for 188 MB of PCM on this disk. At 20,000 old runs the folder walk alone, warm, was
0.42 s for 20,182 folders: the index is what makes the start flat.
