# 027 — Talking with an agent in Sondine

Status: Accepted — 2026-11-09. Amended 2026-12-03: the agent may speak
first, and the user's click may act on their own commitments (§ "The agent
that speaks first"), withdrawn in 0.19 (§ "Withdrawn"); and turning the
discussion on makes the user's Claude write every text the journal holds
(§ "For the daily journal"). Amended 2026-12-23: a passage the user asks for
word for word is named by the agent and written by Sondine (§ "Excerpts").

## Context

Téo (2026-11-09): « pouvoir discuter directement dans l'app avec un agent et
pouvoir sélectionner le modèle en fonction de notre subscription », taking
T3 Code's way of driving the providers he already pays for. Until now an
agent read Sondine only from outside, through MCP (ADR 011): Claude Code or
Codex, started by Téo in a terminal.

A discussion inside Sondine sends what the agent reads (transcripts, names,
context added to conversations) to the provider's cloud. That is Téo's
explicit choice, and it amends ADR 002: the rest of Sondine stays local.

What T3 Code does (studied 2026-11-09 at `pingdotgg/t3code` `ad9e871`, MIT;
no code copied):

- It finds `claude` and `codex` on the PATH of the user's login shell and
  keeps the user's own sign-in: no API key when a subscription is signed in.
- Claude runs through `@anthropic-ai/claude-agent-sdk` with the user's
  installed CLI: one CLI process per thread, prompts pushed into an open
  stream. Sign-in and models come from the CLI's `initialize` answer
  (`account`, `models` with their effort levels), without reaching a model.
- Codex runs as `codex app-server` (JSON lines over stdio): `initialize`,
  `account/read`, `model/list`, `thread/start`, `turn/start`,
  `turn/interrupt`; answers stream as `item/*` notifications.
- Both are coding agents there: shells, file edits and the user's own MCP
  servers stay on.

Measured on Téo's Mac (Claude Code 2.1.319 to 2.1.321, Codex CLI 0.144.4):

- `claude -p` in stream-json with `--tools ""`, `--strict-mcp-config`,
  `--setting-sources ""`, `--system-prompt`, `--disable-slash-commands`,
  `--no-session-persistence`, `--permission-mode dontAsk` and
  `--permission-prompts none` reports exactly the tools of its
  `--mcp-config`, and no memory, CLAUDE.md, skill or slash command; the
  model is never offered another tool. Its `initialize` answers in about
  150 ms with the account and the models. It hands its own environment to
  the MCP servers it starts, and exits when its input closes.
- `codex app-server` keeps tools Sondine cannot turn off, whatever the
  thread's overrides: with every feature it lists turned off and every MCP
  server of the user's configuration disabled by name, a thread still had
  `view_image` (reads any image on disk), sub-agents, `apply_patch`, and the
  tools of MCP servers that come from elsewhere than `config.toml` (Téo's
  browser `yab-browser`, `tippo`), all reachable from its JavaScript `exec`
  tool. Its tool set changes with each weekly release.
- Ephemeral `codex app-server` threads wrote no session file, and neither
  did the Claude flags above (no new file in `~/.codex/sessions`,
  `~/.codex/history.jsonl` or the projects folder of `CLAUDE_CONFIG_DIR`).
- Téo's interactive shell takes 21 s to start (`.zshrc`); a login shell
  (`zsh -lc`) takes about 4 s and already exports `CLAUDE_CONFIG_DIR`
  (a custom folder, where his sign-in is; `~/.claude` holds an expired one).
- The Claude Agent SDK is not open source (its license points to
  Anthropic's commercial terms): bundling it would put a proprietary library
  inside Sondine's AGPL build.

A design review by Codex `gpt-6-astra` (2026-11-09) found that a tripwire watching
events can only detect, not prevent; that the first draft wrote the relay's
key to a file; that discussions bypassed the agents' session cap; that a
relay could start before the socket listened; and that Anthropic's terms on
using a subscription from another product need Téo's reading. Each is
answered below.

## Decision

### Off by default, and what leaves

- **Off by default.** Settings ▸ « Discussion avec un agent » turns it on,
  after a dialog that says what leaves the Mac: what Téo writes and what the
  agent reads to answer (transcripts, names of voices, context added to
  conversations, files and images included) goes to Anthropic with his
  Claude subscription; the agent only reads; what was sent cannot be called
  back, even by deleting the conversation later; nothing is sent without a
  message from him. Turning it off ends every discussion at once.
- **Nothing leaves without Téo.** While the switch is on, the CLI runs only
  for a discussion he writes in (and ends after 10 minutes without a
  message), and briefly to say who is signed in and which models exist.
  A model is reached only for a message he sent.
- **Read-only, through the agent tools only.** The agent reads Sondine with
  the tools of `AGENT_TOOLS` (ADR 011), through the same MCP edge as outside
  agents: the same procedures, the same deletion filter, an answer withheld
  when anything was deleted while it was read. It writes nothing, plays no
  audio, exports nothing.
- **No other tool, no other destination.** The provider's built-in tools
  (shell, files, web, images, memory, plugins, sub-agents) and the user's
  own MCP servers are off, enforced by the CLI's flags; the session starts in
  an empty private folder and the provider writes no session to disk.
  Sondine itself opens no connection: the CLI Téo signed in to does. A
  transcript that tries to steer the agent can only make it read more of
  Sondine, and only to the provider Téo agreed to.

### Providers

- Contract in `packages/engines` (`src/assistants/contract.ts`, ADR 005):
  `AssistantProvider` with `detect` (installed, version, the folder holding
  its sign-in, which account and plan, models with their effort levels) and
  `open` (a session: `send`, `interrupt`, `close`, normalized events: text
  deltas, tool call started and ended, turn ended or failed, session failed,
  with errors classified as `signed-out`, `usage-limit`, `context-full`,
  `unavailable`, `crashed`, `refused-tool`, `protocol`). Product code knows
  no provider.
- **Claude**: the user's `claude` CLI, driven over its headless interface
  (`-p --input-format stream-json --output-format stream-json
  --include-partial-messages`) with the flags measured above,
  `--allowedTools` set to Sondine's tools, `--settings
  {"disableAllHooks":true}`, and Sondine's system prompt. No SDK is bundled.
  Sign-in and models come from the `initialize` control request, as the
  official SDKs and T3 Code do; `interrupt` stops a turn, and a CLI that
  has not stopped 5 s later is ended. These two control messages are what
  the SDKs send, not a documented CLI contract: a CLI that refuses them, or
  is older than 2.1.319, shows as "unsupported". The `default` model is an
  alias: Sondine lists the named model it resolves to.
- **Codex is offered** (ADR 063, 2026-12-05). It was kept out while its
  built-in tools could not all be turned off (above): 0.171 turns off each
  but code mode's `exec`, the one way an MCP server's tools reach its
  models, whose JavaScript has no file, network or process; it runs
  confined in a macOS sandbox, with a throwaway sign-in, Sondine's server
  alone, and Sondine's own check, on the Mac, of the tools each version
  offers each model before a session opens.
- **Antigravity is offered** (ADR 063, 2026-12-05), for the journal and
  « Demander »: a custom agent of the run's, a gate of Sondine's that reads
  every request and every answer, and Sondine's server reached through it
  for the session's tools alone.
- **Tripwire.** Whatever the flags, a session stops at the first sign of a
  tool that is not Sondine's: an `init` listing another tool or MCP server,
  or none at all, a `tool_use` naming another tool, a content block of a
  kind Sondine does not know. It detects; it cannot promise to stop a tool
  already running. For Claude the flags enforce, the tripwire backs them up.
- **Environment.** The CLI gets an allowlisted environment: `HOME`, `USER`,
  `LOGNAME`, `TMPDIR`, `LANG`, `SHELL` from Sondine, and `PATH`, `LANG`,
  `CLAUDE_CONFIG_DIR`, `CODEX_HOME` from the login shell (`$SHELL -lc`,
  10 s; `-ilc`, 30 s, only when a CLI is not found), found once and
  remembered until « Vérifier à nouveau ». Never `ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY`, `NODE_OPTIONS` or `ELECTRON_RUN_AS_NODE`, so a
  subscription is used rather than a key. It also gets
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`,
  `DISABLE_ERROR_REPORTING`, `DISABLE_AUTOUPDATER`,
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `ENABLE_CLAUDEAI_MCP_SERVERS=false` and
  the IDE auto-connect switches off. Settings shows the account, the plan,
  the version and the folder the sign-in was read from; a CLI signed in
  with an API key is labelled « facturé à l'usage ».
- The CLI and its relay run in their own process group, ended as a group;
  each session's working folder is an empty 0700 folder under the user's
  temporary folder (outside the app group container, where macOS would ask
  Téo about another app's data), emptied at every start of core.
- Other providers T3 Code supports (OpenCode, Cursor, generic ACP agents)
  come later, and only those whose built-in tools can be turned off.

### Tools reach Sondine through the MCP edge

- **The local HTTP endpoint** (ADR 063, 2026-12-03): a confined CLI (one
  Sondine starts under its sandbox profile) cannot start the relay, whose
  App Sandbox macOS refuses to nest. Its discussions reach the same edge
  through an MCP endpoint core serves over Streamable HTTP: `127.0.0.1`
  only, never `0.0.0.0` or `::`, a random port, open while a key or a
  hold keeps it and closed when no key nor hold keeps it any more. The
  discussion's `sdc_` key is the bearer, compared by its SHA-256; without
  a valid one, 401 and nothing else. The key is in the MCP configuration
  the CLI reads once from an inherited descriptor (`--mcp-config
  /dev/fd/4`, measured with 2.1.322):
  never on a command line or in the CLI's environment, which another
  program of the user's can read (`KERN_PROCARGS2`), nor in a file or a log.
  A `Host` other than `127.0.0.1:<port>` or `localhost:<port>` (DNS
  rebinding), any `Origin` (a browser's request), a body over 1 MiB: refused.
  No CORS. The same caller, limits, deletion checks and call report as on
  the socket (one MCP session per key). The confined CLI reaches it
  directly, outside its proxy (`NO_PROXY` holds `127.0.0.1:<port>`, that
  address alone; through the proxy, which lets no local address through, the
  session started without Sondine's tools), and its profile allows that
  port on the IPv4 loopback alone (`tcp4`: `ip` would open `[::1]` on the
  same port too, where another program may listen). The port stays
  listening until every confined process given it has exited, its key
  revoked or not: closed earlier, it could be taken by another program the
  process could still reach. A confined start, a detection's too, takes its
  hold before its profile is made and gives it back when the process has
  exited, or at once when the start fails, its cleanup failing or not.
  While core runs, the endpoint is never freed under a live process given
  its port: it listens until every hold is back, whatever the keys, agent
  access or the discussions do. Core's exit is a state: from its first
  step, no send, detection, key or hold starts, and no change heard reopens
  the endpoint or the socket. Core then cancels the detections under way
  and closes the discussions' CLIs, those already closing included, within
  one deadline (5 s) for the closing and the exits together; processes
  still holding the port then get SIGKILL (their process group, signalled
  only while the process lives: never a pid another program may have taken
  since), and their exit is waited for (1 s), before the endpoint closes.
  The limit, so that the app's exit never hangs: a process that outlived
  SIGKILL that long (one stuck in the kernel) would find the port closed,
  as core's exit frees it anyway, and taken perhaps by another program. The stdio relay stays, unchanged, for outside agents.

- Each session gets a key of its own (`sdc_` and 32 random bytes), held in
  core's memory only and revoked with the session. A CLI that starts the
  ADR 011 relay (`sondine-mcp`, unconfined) receives it in its environment
  and hands it to the relay; a confined CLI reads it in its MCP
  configuration from descriptor 4 and sends it to the local endpoint
  (above). Never on a command line or in a file.
- Core listens on `run/mcp.sock` while agent access is on **or** a
  discussion holds a key, and a session starts its CLI only once the socket
  listens. The agent host tells the two kinds apart by the key: an `sdn_`
  key needs agent access on (as before), an `sdc_` key needs the discussion
  switch on and its session alive. One MCP session per discussion key; at
  most 4 discussions keep a CLI at once (the least recently used idle one
  ends for a new one), apart from outside agents' sessions (no cap since
  2026-11-12, ADR 011). Every call is
  checked when it arrives and when its answer leaves, exactly as for
  outside agents.
- A discussion's calls are not in Settings ▸ Agents' log: the discussion
  shows each one where it happened (« A cherché « devis » · 2
  conversations », « A lu une conversation » with a link to open it).

### Discussions

- A discussion is the provider, model and effort of its last message, Téo's
  messages, the agent's answers and what each answer read. Changing the
  model starts a new CLI session, told what was said before. Answers cite
  conversations as links (`sondine://episode/<id>?t=<ms>`) that open the
  conversation at that time; the window renders a small Markdown subset as
  React elements, never HTML, and shows any other address as text.
- Discussions are kept across launches (Téo, 2026-11-10), in the database:
  `chat_discussions`, `chat_messages` (an answer's reads as JSON), and
  `chat_reads`, what each agent read: every episode its answers carried, at
  its input generation, every person and item of context. The edge finds
  them in each answer by shape (an episode summary, any `episodeId`, a
  person, an item of context beside a context kind), wide rather than
  narrow, including what an answer refused for its size still said. When
  anything is deleted (the `Status.deletions` count moves), the discussions
  with a read whose row is gone, or whose episode's input generation moved
  since the first read (a passage deleted, the episode regrouped; a later
  read does not make it fresh again), are erased with their messages
  (secure delete), their CLI ended and the window's copies dropped; the
  list says how many. A person deleted or merged into another also erases
  the discussions that read any of that person's episodes, since a journal
  names voices without ids. Core checks again at every start, for a
  deletion it stopped before following. A discussion that read an episode
  still open may go at the next deletion, since grouping moves its
  generation: erring that way keeps no deleted word. Discussion ids are
  never reused. Each discussion can be deleted by hand; turning the switch
  off ends every session and keeps them.
- An answer that was streaming when core stopped is kept as stopped, with
  what had been stored (the text streamed in memory is lost with core).
- Stop works while a session is still starting (the message then never
  leaves); a session that fails to start releases its key; sessions still
  starting count against the cap; a model change starts the new session
  before ending the old one, and a queued stop of the socket is dropped if
  a key appeared meanwhile.
- Turning the switch off, or quitting, ends every session.

### Excerpts (2026-12-23)

Téo (2026-12-23): « récupérer le contenu à copier-coller d'une partie de la
discussion […] avec un bouton copier, comme quand on partage une
discussion ». Measured on his request about a 32-minute call: 53 steps (49
`get_episode` in small windows, 4 failures) and about 10,000 characters
retyped by the model, mixed with a summary, with no way to copy them. A
model that retypes can also reword.

- **The agent points, Sondine writes.** When the user asks for the words
  themselves, the agent names each passage on a line of its own,
  `[short title](sondine://excerpt/<episodeId>?from=<ms>&to=<ms>)`, and
  never retypes it. Lines that follow each other are one excerpt with
  several passages. Plain Markdown, so every provider writes it, and it is
  read while the answer streams: a line still being written waits for its
  link to close. A malformed link stays text; one inside a sentence opens
  the conversation at the passage, as a citation.
- **From the database, for this discussion's reads.** The window asks core
  for each passage (`chat.excerpt`, read-only, never counted). Core shows it
  only when this discussion's `chat_reads` hold the episode at its current
  input generation, and takes the whole sentences the bounds touch, in
  either order, from the current transcript (one made again since is the
  one shown). Otherwise the card says « Passage introuvable » and shows no
  word. The message keeps only the link: erasing the episode, a passage or
  the discussion erases the excerpt with it, and an excerpt never keeps a
  text the user erased. The window keeps no excerpt once no card shows it, forgets
  every one wherever it forgets discussions (a deletion, a person deleted or
  merged, the switch off, a discussion deleted), and reads them again
  whenever it reads the episodes again (a voice named, a sentence corrected,
  a transcript made again). « Copier » waits for every passage.
- **The card.** The title, the date and the clock times (« 14:41 », as the
  links) opening the conversation there, who said what at what time, folded
  past four turns, and « Copier ». The copy is always the whole excerpt, every
  passage with its own title, date and times, in Markdown, with the names a
  transcript leaves the app with: a voice Sondine only recognized keeps its
  number (ADR 030).
- **Still read-only.** No tool writes or exports; nothing new leaves the
  Mac: what the agent read already went to its provider, and the excerpt is
  written on the Mac from the agent's own reads.
- **Fewer steps.** The instructions say to name the passage rather than
  retype it, to find its bounds with `search_transcripts` restricted to the
  episode (`episodeId`, ADR 011) before reading windows around them.
  `get_episode` sends each sentence compact (what was said, when, by whom;
  not the window's track, audio offset or empty marks), so a long call takes
  far fewer windows.
  A field a tool does not take is refused with the fields it does take, so
  a model that guessed one corrects itself in one call. A read refused for
  its size is advice the agent follows with a shorter window: its step shows
  with its line on why, without the red « échec », and does not count as a
  failure.
- **A whole answer copied** (Téo, 2026-12-23: « de façon très légère, un peu
  comme toutes les autres applications »). A muted icon alone at the foot of
  each finished answer with words, « Copier la réponse » in its tooltip and
  label, shown at rest under the last answer and on pointing or keyboard
  focus under the others, in a place kept for it. It copies the answer's
  Markdown, each excerpt replaced by its card's document, one not found by
  its « Passage introuvable » line, every link into Sondine by its text, and
  never a `sondine://` address; it waits for every excerpt. ✓ for two
  seconds, announced. The excerpt's card keeps its « Copier » in words.
  Both copies (2026-12-23) write two forms of the same content: the Markdown
  as `text/plain`, unchanged, and `text/html` for an app that pastes
  formatted text, built from the passages' data and the answer's blocks
  as the window shows them, everything escaped, links only to http and
  https, never a `sondine://` address nor an image; when both cannot be
  written, the text alone is.
- **A summary stays a summary.** An excerpt answers a request for the words;
  a summary is written as before; both can follow each other. « --- » alone
  on a line is a break.

### For the daily journal (ADR 028, amended 2026-12-03)

Téo, 2026-12-03: « quand on sélectionne Claude dans la partie agent, il
faudrait que tout passe par lui, qu'on ait des résultats clean : les
résumés, les engagements, le journal ». One choice, here, no longer one in
the journal's settings too:

- Turning the discussion on (Settings ▸ Agents) makes the user's Claude the
  writer of the journal's text: the journal and its commitments with their
  check, the commitments' summaries, and « Fait ? » (ADR 028), each a request with no tool and the request's schema,
  through the same CLI, flags and tripwire as a discussion, with the model
  and effort last chosen in the agent panel. Turning it off gives the
  writing back to this Mac at once, and aborts every request of the
  journal still on its way, one waiting for the CLI to be found included.
- **The model proposed** (Téo, 2026-12-03): Sonnet, when the CLI offers it,
  is the model the agent panel proposes before the user chose one, and the
  journal's passes take it until then. A choice the user made is never
  replaced. Measured on Téo's days (ADR 028, "Who writes it"): 84 titles
  that say more than the journal's words against Haiku's 49, as often
  supported by what was said, in half the time.
- **What leaves, and when** (the dialog, the switch's « i »,
  `docs/network.md` say the same): automatically, after each conversation
  ends, its whole transcript leaves for Anthropic, with the names the user
  gave its voices and what the user wrote about those people (ADR 050); for a commitment's summary or a « Fait ? », only the sentences
  it cites and those around them. Never audio, people's photos or colors.
- This is the one use of the switch that does not wait for a message from
  the user: the dialog says so, and no longer says « nothing leaves without
  a message from you ». Nothing more in the anonymous report (ADR 042).
- **A yes counts for what it was told.** The version of the dialog the user
  agreed to is kept (`chat.consent`, 2 since the journal went with it; 3
  since the names given to voices go with it, 2026-12-05: a yes to 2 sends
  no journal until the user agrees again, and this Mac writes meanwhile). A
  discussion turned on before (version 1, « nothing leaves without a
  message ») sends no journal after an update: this Mac keeps writing it,
  and Settings ▸ Agents says that Claude can now write it, with « Voir et
  accepter », which opens the new dialog. Whoever had chosen Claude for the
  journal alone before (its old setting, after a dialog that said the
  journal's text leaves) keeps that yes.
- When Claude does not answer (not installed, signed out, offline, limits),
  this Mac writes meanwhile and nothing waits; what it wrote so is written
  again by Claude once it answers, at most 20 conversations started an hour,
  so a long absence never sends hundreds at once (ADR 028, "Who writes it").

## Consequences

- ADR 002 gains one network use, owned by the user's own CLI, off by
  default. The no-WAN soak runs with the switch off; a packet capture with
  it on is a manual test.
- Sondine depends on a CLI it does not ship. A CLI update can change flags
  or events: detection checks a minimum version, the tripwire stops unknown
  tools and kinds of content, and other unknown events are ignored.
- The relay must exist for a discussion to read Sondine (as for agents);
  without it Settings says so and the box is off.
- Anthropic's Agent SDK overview, as the review read it, asks third-party
  products not to offer claude.ai sign-in or its rate limits without
  approval. Sondine offers no sign-in: it drives Téo's own CLI, signed in by
  him, on his Mac, as T3 Code does. Téo accepts this use for himself
  (below).

## Téo's answers (2026-11-10)

- The agent only reads, for now: no action, even confirmed.
- Discussions are kept across launches, erased with what they read, each
  deletable (above).
- Codex runs confined, behind Sondine's check of its tools (ADR 063).
- Driving his own Claude Code CLI with his subscription from Sondine is a
  use he accepts for himself.

## The agent that speaks first (2026-12-03)

### Withdrawn in 0.19 (2026-12-03)

Shipped in 0.18.0, then withdrawn. Téo, after trying it in the flow lab:
« je crois que j'aime pas cette feature… peut-être plus tard, quand j'aurai
plus de monde dessus et qu'on voit que cette feature est demandée. Autant
que je puisse parler à un agent directement et qu'il puisse me dire :
tiens, voici les commitments à faire récemment », and again: « je trouve ça
mal fait et pas utile ». The question in Settings, the note « Votre journée », its dot
on « Demander », its notification and its procedures (`chat.proactive`,
`chat.setProactive`, `chat.readNote`) are gone. The settings row
`chat.proactive` stays in a database that had it (counts and days, no text):
nothing reads it. What comes next, not decided here: the agent answering
with small pieces to act on (commitments as cards), when asked. The record
below stays as the decision was taken.

Téo, choosing direction C of the study « agent qui aide à s'organiser »
beside A and B (commitment summaries, « Le point »): « faire C aussi en même
temps, mais en faire un setting : voulez-vous être un agent proactif ? Du
coup, il faut penser à un petit système de notification côté agent. Pour
être au courant que l'agent nous parle. » The study counted 140 commitments
over 20 days on his Mac, one marked done: the list is read, not acted on.

### Decision

- **A question, off by default.** Settings ▸ Agents: « Voulez-vous que
  l'agent vous parle le premier ? ». Its « i » says what is true of it:
  each morning this Mac reads the commitments, with no AI model, and writes
  in « Demander » when something is new; nothing is sent. It does not need
  the discussion with Claude on, and its search entry is in
  `settings-index.ts` (ADR 059).
- **One note a day at most, only when something is new.** At the first look
  from 7 h local (core compares a date every 10 minutes, and reads the
  commitments once a day), core posts « Votre journée » when a commitment
  is in one of its lists now that was not in that list when the last note
  was posted (its day and time): one of the user's falls today, one passed
  its date, something owed to the user crossed 7 days, or something already
  owed for a week had its date pass. The last note already said the rest: a
  late commitment does not come back every morning. Nothing older than 30
  days is brought up, a list shows 5 cards and leads to Commitments for the
  others, and no other note comes during the day. Nothing new, no note.
  Days only move forward: a clock set back or a time zone behind never
  looks again at a day already looked at or noted, and never replaces a
  note.
- **What leaves: nothing.** The note is an SQL read of `journal_items` and
  sentences from templates, in the window's language: no model, not the
  journal's Qwen either: the journal's own read of 30 days of commitments
  (`loadJournalItems`), timed in core's log (`proactive.looked`), 0 MB, no
  load and no admission (ADR 016's rules are not reached). Qwen would only rephrase, for 3 to 6 s a draft warm or a 6.3 GB
  load cold, and could invent. Claude writes no note: « Demander à
  Claude », shown on the note while the discussion is on, puts a question
  in the box, and the user sends it or not; what leaves is then what this
  ADR already says.
- **A note keeps no text.** The `settings` row `chat.proactive` holds the
  switch, the notification's, the day last looked at, and the note: its
  day, when it was posted and read, and three counts for the notification.
  No commitment's text or id: the window lays out the cards from
  `journal.commitments` when it shows them, so a commitment deleted,
  rewritten or marked meanwhile shows as it is now, or not at all. Off
  forgets the note.
- **Actions, on the user's click, on the user's commitments.** This amends
  « The agent only reads, for now: no action, even confirmed » (Téo,
  2026-11-10) for the note's cards: « Fait », « Repousser » (to tomorrow, to
  Monday, by a week), and « Copier la relance » for what is owed. They go
  through `journal.mark` (`status: done`, or `due`, which sets
  `due_edited`), the procedure the journal and « Le point » use; nothing
  changes without the click, and only Sondine's data changes. No new write
  procedure, and Claude still gets no tool that writes.
- **The follow-up draft.** « Bonjour Paul, tu as pu envoyer les photos du
  chantier ? »: the commitment's action, an infinitive as the journal writes
  it, after the name the user gave the voice (none without one). French
  says « tu »: whether the user says « tu » or « vous » to the person is
  not known, and no neutral question read naturally (« Petite relance :
  s'occuper de la salle ? » was tried); the user edits it before sending. A
  reflexive verb takes the second person (« s'occuper » gives
  « t'occuper »), the user reads as the journal writes them (`selfAsPronoun`,
  « tu as pu m'envoyer le devis ? »), with no draft where it keeps « à moi »,
  and a voice the action names reads by its name, eliding before a vowel
  (« parler d'Alice », « dire qu'Émile »), or « … » to fill in. A line that
  is not an action gets no draft: in French one not in the infinitive
  (« Camille fait les fiches »), in English one with a subject or an
  auxiliary (« Paul will send the invoice »), in both one that opens on a
  person, the user's own words included. A quoted line is true but nobody
  would send it, so the card keeps « Fait » alone.
- **Knowing the agent spoke.** A dot on « Demander » (the sidebar and the
  window bar) while the note is unread; ⌘J then opens the panel on it, and
  opening it reads it. The panel's header keeps a way back to it. Under the
  switch, « Prévenir par une notification », off by default: a macOS
  notification once per note: core asks main for it as it posts the note
  (`proactive-note`, counts only), so no restart says it again, within the
  permission Settings ▸ Écoute already shows; read, it goes.
- **What is deleted goes from the note at once.** A deletion empties the
  window's journal queries, even under the open note, and reads them again;
  the note also reads the commitments again on focus and every minute.
- **Not counted.** `chat.proactive`, `chat.setProactive` and `chat.readNote`
  are `never` in `USAGE_RULES`: the anonymous report gains no field and no
  name (ADR 042).

### Proposed, not built

- « Ajouter aux Rappels »: a card's commitment as a reminder in Apple's
  Reminders, through EventKit in `native/`. It needs a new permission
  (Reminders), asked on the first click, and writes outside Sondine: a
  decision of its own, with Téo's word on what the reminder holds (the
  action and the date, no transcript).

### Consequences

- The note reads only what the journal wrote: without the journal's model,
  or with the journal off, there is never a note.
- The agent's state is one more stream main follows, for the notification.
- A note posted while the Mac slept comes at the first look after it wakes,
  even in the afternoon: it is still « Votre journée ».

## Rejected

- Bundling `@anthropic-ai/claude-agent-sdk`: proprietary inside an AGPL
  build.
- In-process tools through the SDK's private `mcp_message` control
  messages: a second edge to keep in step with ADR 011's.
- Codex with overrides on the user's `CODEX_HOME`: measured above, it keeps
  other tools and other MCP servers.
- The relay's key in a 0600 file or on the command line: the CLI's
  environment reaches the relay without either.
- A Sondine-side API key field: Téo uses subscriptions; a key would also
  bill differently without saying so.
