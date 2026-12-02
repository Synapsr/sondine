# 059 — Settings: a search, a sidebar, each setting found and lit

Status: Accepted — 2026-12-02 (Téo, reviewing Settings in the flow lab over
a day of annotations; « continuer avec la refonte des settings pour les
améliorer, et ajouter une recherche et plein de petits trucs qui rendraient
les settings plus compréhensibles »). Builds on ADR 037 (Settings as pages),
ADR 057 (few words, help behind a click), ADR 029 (private zones), ADR 047
(the Cloud's plan).

## Context

Settings had grown page by page: long sentences under each switch, parts
with no title, a list of sections that said nothing of their state, and no
way to find a setting but to know where it was. On a wide window the pages
left most of the room empty.

## Decision

- **A search, local.** A field at the top of Settings (⌘F) finds a setting by
  its name, its page, its muted line or help, and words people use for it in
  French and English, whatever the app's language (« micro » finds Écoute,
  « IA » the agents). Only Settings' own words are indexed
  (`settings-index.ts`), on this Mac. A result opens its page on the
  setting: the page scrolls to it, opens a folded part, and lights it a
  moment with the highlighter's yellow.
- **Two panes on a wide window.** The sections in a sidebar (outline marks,
  a hairline between groups), the page beside it; each pane scrolls on its
  own with faded edges (`ScrollFade` in `packages/ui`), so nothing shifts
  from a page to the next and a page is found where it was left. Narrow, the
  sections are rows that say their state (« Ce Mac », « 2 mots »,
  « Activé »).
- **Sections in the order Sondine works.** Général; what it hears, keeps and
  writes (Écoute, Confidentialité, Transcription, Vocabulaire); what it makes
  of it (Voix, Journal du jour); where else it goes (iPhone, Agents);
  Abonnement; then Données, Statistiques, Avancé.
- **Pages read alike.** Rows with a hairline between them, parts under a
  title, names at the page's size, one muted line at most; the rest behind
  an « i » or a help window with a demo (what Sondine keeps, private zones,
  where to transcribe, the browser link). Related settings are a small chip
  at the end of a title's line that opens the other one, lit.
- **Confidentialité, simpler.** The zones as rows with their mark, a menu
  that says what each choice keeps (« Audio seul » only for a zone that has
  it), a window to add a site, a network or hours, a cross to remove one the
  user added, the extension asked for where a zone needs it; how long Sondine
  keeps each type is a page of its own. « Ce qui sort de ce Mac », tried in
  the lab, was left out: it said what the pages already say.
- **Abonnement, a page of its own.** The Cloud's plan, the Founder offer on
  the Cloud's sky, billing and invoices on Stripe's pages, the place's
  reference. While the Cloud transcribes, the sidebar shows the trial's
  minutes or the month's hours; once spent, a card that leads to the plan.
- **What waits on this Mac, in the sidebar.** While this Mac transcribes,
  « 3 en attente · Pourquoi ? » opens each condition the queue waits for,
  with the switches that stop waiting; without a model, the button that
  installs it, or, on a Mac too small for it, why and where else.
- **Nothing new leaves the Mac, nothing new is counted.** Every read the
  home and the sidebar make is « never » in `USAGE_RULES` (ADR 042); the
  Cloud's plan is asked of its server only while it transcribes and the
  window is in sight, at most every two minutes.

## Consequences

- A setting added to a page gets an entry in `settings-index.ts` (its
  anchor, its page, its words in both languages), or the search will not
  find it; the index's test checks each entry's page and words.
- Settings' sidebar uses Nucleo's outline set (`ui-outline-18`, ADR 009);
  everywhere else stays filled.
- Consents keep their two layers (ADR 057): in a step, « Détails » opens the
  earlier text, unchanged, in a window.
