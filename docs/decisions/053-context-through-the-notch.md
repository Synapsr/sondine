# 053 — Context through the notch: drop files, or ⌘V on the island

Status: Accepted — 2026-12-01 (Téo: during a call, drop a file on the notch,
or press ⌘V while the pointer rests on it, to add it to the conversation;
then, on the first renders, a lighter open island). Extends ADR 024, and
amends the open island of ADR 036.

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
  word of the island. A `drop` or `paste` event names its view, and main
  keeps, for each of the current helper's last 64 views, the recording it
  took files for. The gesture goes to the recording shown now **only if the
  view it was made on took files for that same recording**: a view
  replaced meanwhile (the call's detail, its icon) is still that call, but a
  drop begun on one call never lands in the next call's recording. Main
  always answers with a `flash` line, so the island never waits: with no
  recording any more, « Aucune conversation en cours »; with another one
  since, « La conversation a changé : rien n'a été ajouté ».
- Each drop or ⌘V carries a number the helper gives it (`request`, counted
  from 1), and main's `flash` names it again. The helper takes an answer only
  for the gesture it waits for: an answer to an earlier gesture, crossing a
  newer one on the pipes (a slow copy ending after a paste), is dropped and
  never ends the newer one's « Ajout… ». Main says an outcome only while its
  recording still shows, and the helper, which reads the recording from the
  call it shows, clears what the zone says or waits for when that recording
  changes.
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
  would pass the wire's 64 KiB. Main counts them refused (« 20 éléments sur
  25 ajoutés »). A drop whose every path was left out still goes, as `more`
  alone, and main says « Ce fichier ne peut pas être lu ».
- **File promises** are not taken: an attachment dragged from Mail, or an
  image some apps hand over only as a promise to write it later, has no
  path on the pasteboard. The zone does not light for it; saving it first
  (or dragging the image's address from a browser, which comes as a link)
  works.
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
- The open island takes a drop as it is, its zone lit: shrinking it to the
  drop zone under the file could leave the file outside it.
- Someone recognized while a file is on its way, over the island or while
  the zone speaks does not shrink it to their name: the name shows once the
  drop zone has closed.

### ⌘V, on the island only

- ⌘V is an **exclusive Carbon hot key** (`RegisterEventHotKey` with
  `kEventHotKeyExclusive`) that exists only while the pointer is on the
  island. Whether it should exist is worked out again from the pointer's
  real position against the island's current frame, not from enter and exit
  alone: when the pointer comes onto the island or leaves it, on every move
  of the pointer while the key is held (a mouse-moved monitor, no
  permission, only then), **before** the island shrinks or moves (with the
  size it is about to take), when it hides or stops taking context, before
  the Mac or its displays sleep, on another Space, on a display change, and
  when the session goes to another user or the lock screen. While it
  exists, ⌘V reaches the helper alone. That is the point: the pointer on
  the island is the user's way of saying « here ». Anywhere else, ⌘V is the
  app in front's, untouched.
- If Carbon refuses the handler or the key (another app holds ⌘V
  exclusively), the island does without ⌘V and logs `paste-key-taken` or
  `paste-key-refused`; drops still work. The handler checks the hot key's
  own id, and is removed with the key when the helper ends.
- The panel stays non-activating and never key: the app in front keeps its
  focus and its caret, and a paste sends no keystroke to it.
- On the press the helper checks again that the pointer is on the island
  (it unregisters otherwise) and sends `paste`; main reads the clipboard as
  ⌘V on the window does (files copied in Finder, else an image, else text).
- The key is the one that types « v » with ⌘ in the current layout
  (`UCKeyTranslate`: AZERTY, Dvorak, « Dvorak - QWERTY ⌘ »), else the ANSI
  V; a layout change while the key is held
  (`kTISNotifySelectedKeyboardInputSourceChanged`) registers it again on the
  new key. With a password field in front (secure input) macOS sends no hot
  key at all, so nothing is pasted.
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
  Its 2.5 s are its own: the pointer coming or going neither cuts nor
  stretches them. Without an answer in 30 s the island lets go.
- In the open island the zone sits under the call's buttons, 44 pt tall and
  as wide as they are; it says the same things in place, at the same
  height. Otherwise the island opens to the drop zone (64 pt) to say it,
  then closes, or opens if the pointer is on it.

### The open island, lighter (amends ADR 036)

Téo, on the first renders: too much in the open island, a drop zone too
small, two long quiet rows, and people whose conversations say little
there.

- The open and announcing island is **380 pt** wide (340 before): room for
  a drop zone a file finds easily.
- A person suggested is **her name alone**, with a small arrow: a click
  opens her page in the app. Her last conversations stay in the menu bar's
  menu (ADR 025); the notch's wire no longer carries them (`NotchPerson` is
  her id, name and initial).
- « Masquer les personnes » and « Ne plus prévenir » are **two small buttons
  side by side**, half the row each, quieter than the call's; their words
  are shorter (the call's row above says which app).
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
- An earlier conversation with the person is one more click away during a
  call: her page, or the menu bar.

## Review

The code was reviewed twice before merging (2026-12-01). What it holds to:

- A drop or ⌘V made on one call's view never reaches the next call's
  recording: main keeps each view's destination.
- An answer names its gesture: an answer to an earlier gesture is never
  taken for a newer one's, and an outcome is said only while its recording
  shows; the zone clears when the recording changes.
- ⌘V is given back before the island shrinks, moves, hides or sleeps, and on
  any pointer move off it; the hot key is exclusive, and a refused handler
  or key leaves ⌘V alone; a layout change moves the key.
- Someone recognized mid-drag waits for the zone to close.
- An outcome keeps its 2.5 s whatever the pointer does: a close set when the
  pointer left during the add waits for its end.
- A drop whose every path was left out still says why; file promises are
  stated as not taken; the handler and observers are released at the end.
