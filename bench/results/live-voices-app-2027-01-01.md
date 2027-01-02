# Live voices in the app: eight meetings, a call, an hour, and a video call beside

Does the live text that says who is speaking (ADR 068) hold in Sondine itself
what the prototype promised (`live-voices-2026-12-31.md`)? Measured on
2027-01-01 and 02, in the whole app, on fake audio hardware.

**Yes.** The eight meetings come out at 26.3 % tcpWER, the study's figure to
the decimal, with the right number of voices in all eight. A word is on screen
2.2 s after it is said, as before, and the small engine works less than without voices.

- **The written text comes sooner**, by how much depends on the conversation: in an
  ordinary call, the other person's sentences are written after 10 s instead
  of 19 to 23; in a meeting with hardly a pause, after 6 s instead of 30. The user's
  own side of a call does not change.
- **The words are not better**: in the call, 16.6 to 16.9 % errors against 16.1 to
  16.2 % without voices. What is gained is who says them.
- **A video call beside loses no image**, in a test that is kinder than a real one.
- **Past eight people**, voices are wrong without saying so.

## Setup

- MacBook Air M2, 16 GB, on power. The built app (not packaged) started by
  `apps/desktop/scripts/ux/live-voices.ts` on an empty data folder: real
  helper, core, window and workers, recordings played in real time by fake
  audio hardware, the conversation open on screen throughout. Parakeet Ultra F16
  (ADR 019's engine once its own change is merged), the diarizer
  Nemotron-3-Diarization 99M `Q8_0`.
- The diarizer's worker ran from an unsandboxed copy, the data folder being elsewhere
  than the app's; `check-package.mjs` covers the sandboxed one.
- SUMM-RE, the study's eight meetings (159 min, 31,704 words), half of them as a room (the
  microphone), half as a call (the app's sound). AMI, CC BY 4.0, one far
  microphone: ES2004a, IS1009a (4 people each), EN2001a (5 people, 87 min).
- An ordinary call: two of a SUMM-RE meeting's close microphones, one as the
  user's, one as the app's sound, 5 min, 777 words, with its pauses.
- tcpWER with a 5 s collar, cpWER, as in the study. Delays are read on the page
  itself: from the end of a word in the reference to the first time it shows.

## Eight meetings

| Meeting | tcpWER     | cpWER  | Voices (true) | On screen, median / 9 in 10 | Written, median / 9 in 10 |
| ------- | ---------- | ------ | ------------- | --------------------------- | ------------------------- |
| 007a    | 27.2 %     | 26.5 % | 4 (4)         | 2.3 / 3.9 s                 | 6.1 / 11.7 s              |
| 012c    | 25.2 %     | 24.8 % | 3 (3)         | 2.2 / 3.6 s                 | 6.2 / 12.9 s              |
| 013c    | 25.8 %     | 24.9 % | 4 (4)         | 2.2 / 3.7 s                 | 5.9 / 12.4 s              |
| 024c    | 21.6 %     | 20.9 % | 3 (3)         | 2.1 / 3.5 s                 | 6.0 / 12.5 s              |
| 047a    | 18.6 %     | 17.8 % | 3 (3)         | 2.2 / 3.6 s                 | 6.9 / 13.3 s              |
| 077c    | 29.2 %     | 28.4 % | 4 (4)         | 2.2 / 3.7 s                 | 5.9 / 13.1 s              |
| 093c    | 25.4 %     | 24.7 % | 3 (3)         | 2.2 / 3.5 s                 | 7.2 / 14.6 s              |
| 102a    | 34.7 %     | 33.3 % | 4 (4)         | 2.3 / 4.0 s                 | 5.6 / 13.2 s              |
| **All** | **26.3 %** | 25.5 % | 8 of 8        |                             |                           |

A voice's name comes 0.1 to 0.3 s after the words. 007a without voices: on screen
2.6 s (9 in 10 under 9.0), written 30.2 s (42.6): the summed tracks leave few pauses, and the
old live text waits for one.

## An ordinary call

Two runs each, without voices → with.

|                                       | Run 1         | Run 2         | Beside a video call |
| ------------------------------------- | ------------- | ------------- | ------------------- |
| tcpWER                                | 16.1 → 16.9 % | 16.2 → 16.6 % | 18.3 → 16.6 %       |
| On screen, median                     | 2.4 → 2.3 s   | 2.3 → 2.3 s   | 2.4 → 2.3 s         |
| On screen, the user's side (Annotate) | 2.3 → 2.2 s   | 2.2 → 2.2 s   | 2.2 → 2.1 s         |
| Written, the other person, median     | 18.8 → 10.1 s | 23.0 → 9.9 s  | 18.5 → 10.2 s       |
| Written, the other person, 9 in 10    | 39.4 → 16.1 s | 40.1 → 15.9 s | 40.5 → 16.5 s       |
| Written, the user's side, median      | 17.0 → 16.4 s | 17.0 → 16.7 s | 16.5 → 16.4 s       |

ADR 065's phrase is read on the user's side: it is heard no later.

## How a voice is read

The study's rule (segments of a voice under 0.5 s apart, up to 10 s) cut the
other person of the call into pieces too short for the engine: 32.9 % errors on
their side, against 25.9 % without voices. Joined up to 2 s apart while nobody
else speaks, up to 15 s, they come back to 26.7 %. Outside the app, on the same diarization
(`turns.py`), tcpWER:

| A voice's segments joined        | Eight meetings | ES2004a + IS1009a | EN2001a    |
| -------------------------------- | -------------- | ----------------- | ---------- |
| under 0.5 s, to 10 s             | 26.3 %         | 31.6 %            | 22.7 %     |
| under 1 s, to 15 s, if alone     | 25.9 %         | 30.8 %            | 21.5 %     |
| **under 2 s, to 15 s, if alone** | **25.5 %**     | **30.6 %**        | **21.2 %** |
| under 2 s, to 20 s, if alone     | 25.5 %         | 30.3 %            | 20.9 %     |
| under 3 s, to 20 s, if alone     | 25.5 %         | 30.3 %            | 20.8 %     |

Longer gains a little more on AMI, and keeps the written text waiting. Here the diarizer hears the whole recording; in the app, only what Sondine
took for speech, which costs the 0.8 point between 25.5 and 26.3 %.

**Speech no turn holds.** The live text without voices shows it. Read as well, without a
voice, from some length on (ins / del / sub, eight meetings):

| Read         | tcpWER | ins / del / sub  | Given to the right voice |
| ------------ | ------ | ---------------- | ------------------------ |
| Nothing      | 25.5 % | 5.2 / 9.9 / 10.4 |                          |
| From 0.5 s   | 26.2 % | 5.9 / 9.9 / 10.4 | 26.0 %, 5.7 / 9.7 / 10.5 |
| From 1 s     | 25.7 % | 5.4 / 9.9 / 10.4 | 25.6 %, 5.4 / 9.8 / 10.4 |
| **From 2 s** | 25.5 % | 5.3 / 9.9 / 10.4 | 25.5 %, 5.3 / 9.9 / 10.4 |

The last column supposes that the words went to whoever the reference says was speaking:
at best, reading every half second finds 0.2 % of the words and makes up 0.5 %. AMI
says the same (30.6 → 30.9 %, 21.2 → 21.2 %). From 2 s on it costs nothing and is rare, 9
times in these eleven recordings; it is for the people past the eighth, below, and is what the app does.

**The quiet between sentences.** The diarizer gets 2 s of quiet after each, to
settle it. Made of zeros beside a room's noise, it took two people for one:
on five synthetic pairs at five noise levels, 60.6 % of the time went to the right
voice, and 83.5 % with noise as faint as the quietest moment just heard.

## After a pause

A new diarizer hears again the last 5 min and its voices are matched to the
old numbers. Started again at five moments of the eight meetings, all the speech
kept its number (the rule was set on them); on AMI, which had no part in
it, 95.6 % of 2,816 s, 3.7 % under a new number and 0.7 % under a wrong one.

## One far microphone, and a long conversation

| Meeting | tcpWER | Voices (true) | On screen | Written | Words Sondine's detector never heard |
| ------- | ------ | ------------- | --------- | ------- | ------------------------------------ |
| IS1009a | 33.3 % | 4 (4)         | 2.1 s     | 6.5 s   | 1.1 %                                |
| EN2001a | 31.3 % | 5 (5)         | 2.2 s     | 7.0 s   | 12.1 %                               |
| ES2004a | 61.0 % | 4 (4)         |           |         | 16.2 %                               |

On a faint recording the limit is the speech detector, which live voices do not
change: what it does not hear is in no text, live or final. ES2004a was cut by
it into four conversations, each with its own numbers; scored as one meeting,
that counts as errors too. The eight French meetings lose nothing there.

In EN2001a each person keeps one number for the 87 minutes.

## More than eight people

Fifteen people of SUMM-RE in a row, 1,000 s, more than the model's eight
voices. The first eight get a number each and keep it to the end. The three who
then speak the most (992 words) get none of their own:

| Shown                       | Words |
| --------------------------- | ----- |
| under someone else's number | 66 %  |
| without a voice             | 21 %  |
| not at all                  | 10 %  |
| while another voice speaks  | 3 %   |

## Cost

| Run                          | GPU    | Memory, Sondine whole | The diarizer's worker   |
| ---------------------------- | ------ | --------------------- | ----------------------- |
| The call, without voices     | 1.74 W | 1.97 GB at most       |                         |
| The call, with               | 1.40 W | 1.96 GB               | 0.7 % of a core, 150 MB |
| 007a, 20 min, without voices | 2.54 W | 2.37 GB               |                         |
| 007a, 20 min, with           | 1.10 W | 2.12 GB               | 0.8 %, 153 MB           |
| EN2001a, 87 min, with        | 0.94 W | 2.41 GB               | 0.7 %, 149 MB           |

GPU power is the whole Mac's, every 15 s. It goes down with voices because a
turn is short: without them the sentence being said, up to 30 s, is read
again every 2 s, and a long one again whole at its end.

**The window.** Its cost grew with the text: from 11 to 23 % of a core over the 20
minutes, with 18 % in the GPU process, against 8 to 13 % and 13 % without voices. Each
sentence's entrance stayed held by the page after its end, one animation per sentence,
491 by then, and every frame of the sentence being said paid for them all. Let go (one
word of CSS), the same meeting ends at 12 % and 6 %, and Sondine whole at 1.97 GB
instead of 2.12. The other figures of this note were taken before that fix; 007a's
words come out the same (26.8 % and 27.2 %), and so do its delays and power.

Over the 87 minutes, power and both workers' memory stay flat and no delay grows.

## Beside a video call

`call.mjs`: two pages of one browser, WebRTC over the loopback, 720p at 30
images a second each way, a synthetic picture and a tone.

|                                    | Alone  | Live text without voices | With voices |
| ---------------------------------- | ------ | ------------------------ | ----------- |
| Images shown, of those sent        | 95.1 % | 96.6 %                   | 97.1 %      |
| Images dropped / freezes           | 0 / 0  | 0 / 1                    | 0 / 0       |
| Call limited by processor, network | no     | no                       | no          |

**What it does not prove**: both sides run on this Mac, with no camera, no real
network, no call app and no screen sharing; a cheap picture to encode; five minutes.

## Not measured

A real call with a real call app; a real microphone in a room; on battery (live
text rests there); languages other than French and English; the installed,
signed app, sandbox on; a free recording of an ordinary one-hour
conversation was not found, EN2001a stands for it.

## Reproduce

`apps/bench/src/asr/live-voices/`: `turns.py` (the joins), `score.py`,
`screen.py` (delays on the page), `call.mjs` (the video call), `ami.py`;
`apps/desktop/scripts/ux/live-voices.ts` (the app). AMI's and SUMM-RE's sound
and text stay outside the repository.
