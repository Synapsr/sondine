# 050 — A person's profile: a photo, a colour, a few words

Status: Accepted — 2026-11-29 (Téo, for 0.12.0: « des profils pour les
personnes : une photo, une couleur, une description », read « par l'app, le
journal et l'agent », in a PR of its own). Builds on ADR 012 (names belong to
the user), ADR 025 (undo), ADR 027 (agents read, never write), ADR 028 (the
journal), ADR 042 (what the statistics count) and ADR 048 (backup).

## Context

A person was a name. Their colour came from their id (one of the six voice
highlighters), their avatar was an initial, and nothing told the journal or
an agent who « Marie » was: a colleague, a sister, the plumber.

## Decision

A person the user named has a **profile**: three optional fields in
`person_profiles`, one row per person that goes with them (cascade), written
only by the user from the person's page (the photo by a click on their
avatar or an image dropped on it, as in Contacts; the rest as Settings' rows):

- **A photo**: a square picked from a file on the Mac, made small in the
  window (192 × 192 pixels, WebP, at most 64 KiB) before it reaches core. It
  lives in the database as bytes (`photo`, `photo_type`), so it goes with the
  person, with a backup and a restore (ADR 048), and with nothing else: no
  file of its own, never the original. The window reads it as a `data:` URL
  (the CSP already allows `data:` images); it never travels anywhere else.
  Agents do not get it.
- **A colour**: one of the six voice highlighters (`tint`, 1 to 6), the one
  the person's voice, name and avatar wear everywhere. Null keeps the colour
  their id gave, so no one changes colour by this change.
- **A description**: the user's own words on them, at most 500 characters.
  It is shown on their page. Agents read it in `list_people` and
  `get_person` (`description`), as data like a note, never as instructions.
  The journal's model reads it beside the voice it names: `P2 (the user's
  words on them: « … »)`. Only a voice the user named carries it, never a
  voice Sondine only recognized, and it goes to the user's Claude only when
  they chose Claude for the journal (ADR 028). The journal still writes `{P2}`,
  never a name.

A merge keeps the profile of the person who stays and fills an empty field
from the person merged away; undoing a merge or a deletion (ADR 025) brings
both profiles back as they were.

What leaves the Mac (`docs/network.md`): the description only, to an agent
over MCP, to the discussion with an agent (ADR 027, whose tools are the same
reads), and to Claude when it writes the journal (« écrit »); « relu » sends
only the sentences around a commitment, never a description. The photo and
the colour leave for nowhere: `people.looks` has no MCP tool, `list_people`
and `get_person` carry neither, and the journal's request names neither.
The consent texts of these three say so.

The new procedures (`people.looks`, `people.setProfile`, `people.setPhoto`)
are the window's only. The statistics never count them (`never`, ADR 042):
counting them would be a field the user never said yes to.

## Consequences

- A description is part of the journal's input (`journalInputHash`): a
  conversation written after the change reads the new words, and a writing
  under way when it changes is not published. A journal already written stays
  as it is; nothing is written again for a new description.
- The photo makes the database larger by at most 64 KiB a person.
- Sondine never guesses a profile: no photo from contacts, no colour from a
  name, no description written by a model.
