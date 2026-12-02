# 057 — The landing's look in the app, less text, help behind a click

Status: Accepted — 2026-12-02 (Téo, reviewing each screen in the flow lab
over a day of annotations; « tout ce qui a été fait côté UI sur le thread du
labo, j'aimerais qu'on le mette dans la prochaine mise à jour »). Builds on
ADR 033 (the theme), ADR 037 (one action per place), ADR 049 (the flow lab,
where every screen was reviewed).

## Context

sondine.app had found its look: the moving skies (WebGL noise and grain, in
four palettes), square corners, few words. The app still read as a settings
panel: long sentences under every control, explanations repeated on every
screen, pills and rings of different shapes, a transcript as a list of
lines. Téo asked for the site's touch, an app that explains itself through
its actions, and any longer explanation one click away, gone once read.

## Decision

- **Few words; help behind a click.** An action names what it does. What
  takes more waits in a Hint: one line under the pointer, a small window on
  a click with a demo made of the app's own parts on invented words, and
  « Compris », after which it is gone (`useSeen`, kept in this window's
  storage; Settings › « Revoir les aides » brings them all back).
- **Consents in two layers.** Two or three short points, then « Détails »,
  which holds the earlier text unchanged. The Cloud's second point names
  the people and the software agents who run its server (Téo, 2026-11-27).
  The anonymous report's question and fields (ADR 042) do not change.
- **The skies.** `SkySurface` takes the site's palettes (plum, jade,
  violet, moss) with its own place and direction in the noise at each
  mount. It draws at about 15 frames a second, at most at 2× the screen's
  pixels, and stops whenever the window is hidden or behind another
  (`watchWindowStill`, `data-still` on the root); under reduced motion it
  is one still frame. Measured once on Téo's Mac with the agent's panel
  open on its sky: about 6 % of one core more, GPU within the noise. Skies
  turn only where a sky is shown: the first run, the agent's panel while
  off, the Cloud's card, and the sidebar's card while a conversation goes
  on.
- **One shape.** Corners follow the components' radii, an inner one being
  the outer less its inset; no pills. Ways out on the left, the action on
  the right. Rows of one height; one time column.
- **The screens.** Today: the play on each row's tile, quieter moments, a
  filter by kind and tag. A conversation in three tabs (transcript, summary,
  context), its live text as paragraphs, its turns as a chat. People with
  their facts and a paged, searchable list; photos framed before they are
  kept (`zriz`, MIT, no runtime dependency, run on the page without its
  worker under the window's policy, ADR 010). Commitments in two columns,
  one-click actions, several chosen at once. Search with several tags at
  once (`tags` beside `tag`, which MCP clients keep).

## Consequences

- Text the user reads shrinks a lot; the earlier long sentences live on in
  « Détails » and in the Hints, nowhere else.
- The help's « seen » state is per window storage: a new Mac or cleared
  storage shows each Hint once more.
- A sky costs only while it shows; any new one goes through `SkySurface`
  and its pauses.
- Search links holding a single `tag` in their URL no longer apply it; the
  screen reads `tags`.
