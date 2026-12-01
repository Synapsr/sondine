# 052 — The agent panel: a conversation's own by default, sized by hand

Status: Accepted — 2026-12-01 (Téo, testing the panel on a call of an hour:
⌘J from a conversation should ask about it, the reads that failed said
nothing, and the panel wants more width and less chrome). Amends ADR 037
and ADR 027.

## Context

ADR 037 opens the agent panel on the screen it starts from and leaves
« Limiter » off: the agent reads everything, from where the user stands.
From a conversation, the question is nearly always about it, and an
unlimited agent wanders off to search other days.

On a call of an hour the agent's `get_episode` failed three times in a row
before one passed. The whole transcript (1,075 segments) was too long for
one answer, as expected; the advice that came back, « windows at most 30
minutes apart », was not enough: thirty minutes of a call where everyone
talks still weighed more than an answer may (446 and 455 segments). The
panel showed « échec » and nothing else, and « ouvrir » beside each failed
read led to the conversation already on screen, so it did nothing.

## Decision

- **⌘J from a conversation is about it.** A new discussion opened on a
  conversation starts with « Limiter » on; on a day, a person or anywhere
  else it starts off, as before. The user turns it off in the chip's menu
  before sending, and a discussion keeps its limit (ADR 037). Opened from a
  conversation the discussion shown did not start on, the panel starts a
  new one there; elsewhere it shows the one it showed.
- **A transcript too long says what fits.** The edge measures the answer it
  refused and names the longest window from the start asked whose answer
  fits, with some room under the limit, the limit itself before it gives up (its `fromMs`, its `toMs`, how many minutes), counting every segment
  that overlaps it as `get_episode` sends them, never more than
  `get_episode` takes; it always ends after its start, so following it goes
  forward. When what overlaps the start cannot fit whatever the window (one
  segment too long, or several said over one another), it says so and where
  a window fits again, rather than bounds that would fail again. The
  discussion's instructions say to read long conversations in windows and
  to follow that advice.
- **A failed read says why.** Each read keeps why it failed: too long,
  outside the limit, arguments refused, not found, too many at once,
  something deleted meanwhile, the answer ended first, or an error. A click
  on the line shows it in a sentence. Nothing of what was read is shown.
  Reports come when a call ends, in any order, and a refusal comes at once:
  each finds its line by the tool use id Claude Code puts in its request
  (`_meta`, `claudecode/toolUseId`), never by the order they come in.
  Without that id, an answer goes to a running call with the same
  arguments, and a failure waits until the provider says which call failed:
  a call that runs or will succeed is never marked failed on a guess.
- **« ouvrir » only where it opens something.** A read links to its
  conversation only when it succeeded (a failed read's id may be wrong),
  never to the conversation on screen, and at the window it read.
- **No line under the box.** « Votre message et ce que l'agent lit dans
  Sondine partent chez Anthropic » goes: the panel needs its height, and
  the confirmation dialog (ADR 027) and Settings ▸ « Discussion avec un
  agent » say what leaves and to whom. The provider stays shown in the
  panel by its models' names. This replaces « the provider shown » among
  ADR 037's acceptance criteria.
- **Model and effort apart.** Two small menus at the foot of the box, one
  line per choice: the models by name and version, the CLI's descriptions
  left out (they are in English and long); the effort levels in the app's
  language.
- **Every discussion at once.** A button in the panel's header shows the
  overview in place of the discussion: every discussion under the day it
  was last written in, with its first message, where it started (a lock
  when limited to it), when, and its model, and which one still answers. A
  click opens one; « + » starts a new one. The « ⋯ » of an open discussion
  keeps a new one and deleting it.
- **Width by hand.** The panel's left edge drags it between 320 px and what
  leaves the screen 520 px beside it. A window too narrow for the sidebar,
  those 520 px and the narrowest panel (under 1,096 px) lays the panel over
  the screen, the sidebar still visible, as a narrow window did; the
  sidebar's own compact width still comes at 55rem. Over the screen it
  takes the full height below the title bar, as it does beside it. The
  arrow keys move it by
  16 px and a double click gives back 24rem. A button beside « ⋯ » toggles
  a wide view of 720 px, within the same bound. The width is the window's
  own setting, kept in its storage, and not part of a backup.

## Consequences

- A discussion started on a conversation cannot search other days until
  the user lifts the limit; ADR 037 judged that limit too costly as a
  default everywhere, and it stays off everywhere else.
- `ChatToolUse` gains `failure` and `fromMs`. Reads stored before them have
  neither: they show the general reason and open at the conversation's
  start.
