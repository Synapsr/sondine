# 058 — Sondine speaks the Mac's language, unless the user chose one

Status: Accepted — 2026-12-02 (Téo, after a French user saw the app in
English: « que l'app détecte la langue comme le fait le site »).

## Context

The window asked Paraglide for the language: the user's choice in
localStorage, then `app.getLocale()` from main, then English. Main's menus,
menu bar, notch and notifications used `app.getLocale()` alone. Three faults
added up:

- `app.getLocale()` is the language macOS picked for the bundle, not the
  Mac's. The packaged app declared no localization (`build-mac.mjs` packages
  from the local Electron, without its `.lproj` folders), so macOS ran it in
  English on a French Mac. Checked on a copy of Electron.app and on an
  electron-builder build: `-AppleLanguages (fr-FR)` gave `en-US`, and `fr`
  once `CFBundleLocalizations` lists `fr`.
- Paraglide's localStorage strategy keeps the first language it finds as if
  the user had chosen it: every first launch on a French Mac kept « en ».
- Main never heard the choice made in Settings: the menus stayed in the
  first language.

## Decision

- **The rule** (`src/shared/language.ts`): the user's choice, else the first
  of `app.getPreferredSystemLanguages()` Sondine speaks (`fr-CA` is French,
  `de-DE, fr-FR` is French), else English. As the site does.
- **The bundle declares its languages**: `CFBundleDevelopmentRegion` en,
  `CFBundleLocalizations` en and fr, and `fr.lproj/InfoPlist.strings` for
  the permission prompts. macOS's own items (the Edit menu's dictation and
  emoji, open and save panels) follow the Mac. `check-package.mjs` checks
  all three.
- **Only a choice is kept.** The window's own strategy (`custom-choice`)
  reads `sondine.locale` and writes it only when the user picks a language;
  backups still carry that key (ADR 048), and a backup without it restores
  « no choice »: the Mac's language. A kept « en » from 0.16 or before
  may have been a guess and is dropped once (`sondine.locale.explicit` marks
  it done); a kept « fr » was chosen.
- **Main follows the window.** The window sends its choice, or none, at
  each load and on a change (`sondine:language`); main keeps it in
  `language.json` in Chromium's profile for launches without a window, and
  rebuilds the menus, the menu bar and the notch at once.

## Consequences

- A user on a French Mac who had picked English before 0.17 sees French
  once, and picks English again.
- Chromium's own strings (a field's context menu, spelling) follow the Mac,
  not the choice in Settings.
- The helper apps show no text of their own; the notch shows what main
  sends. The iPhone app already declared French (string catalogs).
