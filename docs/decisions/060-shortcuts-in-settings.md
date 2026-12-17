# 060 — Every shortcut of the app in one registry, chosen in Settings

Status: Accepted — 2026-12-02 (Téo: « ajouter dans les settings une partie
shortcuts, avec TanStack Hotkeys… si ce n'est pas le cas partout, il faut
uniformiser. Et on pourrait customiser tous les shortcuts de l'app »).
Builds on ADR 059 (Settings and its search).

## Context

A typed registry over TanStack Hotkeys held nine actions (theme, search,
palette, agent, the player), with the user's changes in the window's
storage. Other keys were `keydown` handlers of their own (the conversation's
tabs, the calendar's arrows and zoom, ⌘F in Settings), and main had its own:
⌘, in the menu, ⌃⌥⌘V and ⌃⌥⌘K from any app. None of these could be changed,
and main could not read what the window kept.

## Decision

- **Three kinds of keys.** The app's actions go through the registry and can
  be chosen (20, in five groups: Général, Lecture, Conversation, Calendrier,
  Partout sur le Mac). A control's own keys (↩ and ⎋ in a field, the arrows
  of a list or of the transcript's lines) stay with the control. The
  system's (⌘Z, ⌘C, ⌘Q…) are macOS's.
- **Scopes.** An action is the window's, the player's, one page's (a
  conversation, the calendar, Settings), the menu's, or the Mac's (main
  registers it with no window open). Two actions share a chord only when
  their scopes never meet: two pages, or a page and the player, where the
  page's key wins while it shows (the calendar's ← and →).
- **One way to write a key.** A key is kept as it reads on the person's
  keyboard (« Mod+L », « Mod++ »), never as its place (« Mod+[KeyL] »): the
  recorder reads what the key types, and the key's place only where ⌥ typed
  another character. The rules every key follows (the actions, scopes,
  defaults, the keys the Mac keeps, clashes) live in
  `shared/shortcut-rules.ts`, for the window, core and main alike. The
  calendar's zoom answers ⌘= and ⌘+ while its default is kept.
- **Core keeps the choices.** `shortcuts.get` and `shortcuts.set` read and
  write one settings row: one source for the window and main, kept across
  updates and in a backup. Main reads it when core is ready and again when
  the window says it changed (`shortcutsChanged`, the preload bridge), then
  rebuilds its menu, the menu bar's items and the shortcuts from any app
  (`shared/main-shortcuts.ts` spells a binding as an Electron accelerator).
  Core refuses unknown actions, malformed keys, the Mac's own (⌘Q, ⌘W, ⌘C,
  ⌘V, ⌘X, ⌘Z, ⌘A, ⌘H…), a key from any app without ⌘, ⌃ or ⌥, and two
  actions on one key; main checks again before it registers a key, and keeps
  the default otherwise. Saves go one after the other, each from the latest
  choices. Choices an earlier version kept in the window's storage move to
  core once; the window's copy goes only once core kept them. Both procedures are « never » in `USAGE_RULES` (ADR 042).
- **Settings › Raccourcis.** Each action with its keys; a click records new
  ones (⎋ cancels, ⌫ unbinds), one row at a time (another click or the focus
  leaving cancels); a key another action holds, or one core would refuse, is
  refused in one line; « Rétablir » for one, « Tout rétablir » for all. Every action is in
  Settings' search.

## Consequences

- A new app shortcut is an entry in `shared/shortcut-rules.ts` (id, scope,
  default) and `registry.ts` (label, words, group), used through
  `useShortcut`, never a `keydown` handler.
- A shortcut of another process (the dictation's, held by
  `sondine-dictation`, ADR 056) is in Raccourcis, with the keys from any
  app, and changed there as on its own page (one key alone, Fn, included);
  it is kept once, in its own settings, because Carbon takes a key's place
  where the registry keeps a key as it reads. `shared/dictation-keys.ts`
  reads both one way, and core refuses a key one holds for the other
  (`shortcuts.set`, `dictation.setSettings`), so neither takes the other's.
