# 053 — Context through the notch: drop files, or ⌘V on the island

Status: Accepted — 2026-12-01 (Téo: during a call, drop a file on the notch,
or press ⌘V while the pointer rests on it, to add it to the conversation).
Extends ADR 024 and the island of ADR 036.

## Context

During a call the conversation's window is rarely in front: the call's app
is. ADR 024 gives two ways to add context without it, ⌃⌥⌘V and the menu
bar, both for the clipboard only and both blind (the menu bar says the
outcome for 2.5 s). The island beside the notch (ADR 036) is on screen all
call long, at the top, where a file dragged from the Finder or a browser
can reach it.

Two things make it delicate. The island's panel never becomes key (ADR 036:
the call keeps the keyboard), so it gets no keystroke, ⌘V included. And
⌘V belongs to the app in front: taking it anywhere but on the island would
steal every paste on the Mac.

## Decision

### What the island takes, and where it goes

- The island takes files and ⌘V while it shows a call **with its
  recording** (`call.episode`): what it adds goes to that episode, the
  conversation the call's « Ouvrir » opens. Without one (the call is not
  listened to, or nothing was said yet) it shows no drop zone and takes
  neither: it never offers what would fail. A card or people alone take
  nothing.
- Main sends the zone's words with each `show` (`context`: the hint, what
  a file over it says, what it says while adding), translated, as every
  word of the island; the helper never knows the episode. A `drop` or
  `paste` event names its view, and main adds to the recording the island
  shows **now**: a view replaced meanwhile (the call's detail, its icon) is
  the same call. Main always answers with a `flash` line, so the island
  never waits; with no recording any more it says « Aucune conversation en
  cours ».
- Main calls the procedures a drop or ⌘V on the window calls:
  `context.add` with the dropped files' paths (or the link), and
  `context.paste`, for which core asks main for the clipboard
  (`read-clipboard`). Everything ADR 024 says holds: what an item is, its
  anchor (the whole conversation's), the copy into the container, the 1 GiB
  and 20 files limits, ⌘Z in the window. No new procedure, no new usage
  event.

### Files dropped

- The island's SwiftUI view is the drop target (`onDrop` for file URLs and
  URLs). On a drop the helper reads the drag pasteboard: file URLs, else the
  first `http(s)` link (a page dragged from a browser). It sends their
  **paths**, at most 20, each an absolute path of at most 1,024 code points;
  the others are counted in `more`, and so are the last paths when the line
  would pass the wire's 64 KiB. Main says them refused (« 20 fichiers au
  plus à la fois »).
- The helper reads no file: it stays in its sandbox with no file
  entitlement, and the path goes to core, which follows it once and takes
  only a regular file outside Sondine's data (ADR 024). A folder is refused
  as unreadable. Selected text dragged is not taken: ⌘V covers it.
- **Coming to the island**: a file dragged toward the notch opens the
  island before it gets there. While the island takes files, the helper
  watches the left button with global monitors (mouse events need no
  permission): down, dragged, up. Each dragged event is only arithmetic,
  `NotchGeometry.approaches`: under the top of the screen, as wide as the
  open island, down to 48 pt below the notch's band. Inside that zone it
  asks the drag pasteboard, once per drag, whether a drag began since the
  button went down (its change count) and whether it carries files or a
  link. Then the island morphs to **drop**: the notch's band and one dashed
  zone, « Déposez des fichiers ou ⌘V », lit with « Relâchez pour ajouter à la
  conversation » while the file is over it. Taller than the approach zone,
  it opens under the file. Leaving the zone, or letting go elsewhere,
  closes it.
- The open island takes a drop as it is, its hint row lit: shrinking it to
  the drop zone under the file could leave the file outside it.

### ⌘V, on the island only

- ⌘V is a **Carbon hot key** (`RegisterEventHotKey`) that exists only while
  the pointer is on the island: registered when the pointer comes onto it
  (the tracking area's enter, checked against the island's frame), removed
  when it leaves, when the island hides or stops taking context, and when
  the session goes to another user or the lock screen. While it exists, ⌘V
  reaches the helper alone. That is the point: the pointer on the island is
  the user's way of saying « here ». Anywhere else, ⌘V is the app in front's,
  untouched.
- The panel stays non-activating and never key: the app in front keeps its
  focus and its caret, and a paste sends no keystroke to it.
- On the press the helper checks again that the pointer is on the island
  (it unregisters otherwise) and sends `paste`; main reads the clipboard as
  ⌘V on the window does (files copied in Finder, else an image, else text).
- The key is the one that types « v » with ⌘ in the current layout
  (`UCKeyTranslate`, looked up at each hover: AZERTY, Dvorak, « Dvorak -
  QWERTY ⌘ »), else the ANSI V. Another app holding ⌘V as a hot key keeps it
  (the helper logs `paste-key-taken`). With a password field in front
  (secure input) macOS sends no hot key at all, so nothing is pasted.
- **Rejected**: a global key monitor (needs Input Monitoring, and cannot keep
  the keystroke from the app in front, which would paste too); making the
  panel key while hovered (takes focus from the call's app, which AppKit
  cannot hand back to another app); an event tap (Accessibility permission,
  and every keystroke of the Mac goes through it).

### What it says

- While main works, the zone says « Ajout à la conversation… » with a
  spinner (a large file is copied first, ADR 024); then main's `flash`, for
  2.5 s: « Ajouté à la conversation », « 3 éléments ajoutés à la
  conversation », « 2 éléments sur 3 ajoutés », or why nothing was
  (« Fichier trop volumineux (1 Go au plus) », « Ce fichier ne peut pas être
  lu », « Plus assez d'espace sur le disque », « 20 fichiers au plus à la
  fois », « Texte trop long », « Presse-papiers vide », « Aucune conversation
  en cours », « Rien n'a été ajouté »). A green check marks what was added.
  Without an answer in 30 s the island lets go.
- In the open island the zone is one quiet line under the call's buttons;
  it says the same things in place, at the same height. Otherwise the island
  opens to the drop zone to say it, then closes, or opens if the pointer is
  on it.
- The window shows the items at its next refresh, as for ⌃⌥⌘V.

### Cost

- Nothing runs while no call with a recording shows. During one: three
  global mouse monitors doing arithmetic on each drag, one pasteboard query
  per drag near the notch, and a hot key that exists only under the pointer.
  The capture path is not touched.

## Consequences

- A file reaches the conversation from any app in one gesture, and the
  clipboard without leaving the call; the outcome shows where the gesture
  ended.
- While the pointer rests on the island, ⌘V pastes into the conversation,
  not into the app in front, even if the user meant the app. Moving the
  pointer away is all it takes to give ⌘V back.
- Nothing is added during a call Sondine does not record, and the island
  says nothing about it: there is no zone to drop on.
- The notch lab (`dev:notch`) answers drops and ⌘V as core would, without
  core.
