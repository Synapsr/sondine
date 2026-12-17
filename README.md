<h1 align="center">
  <a href="https://sondine.app">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/sondine-wordmark-dark.svg">
      <img src="docs/images/sondine-wordmark.svg" alt="Sondine" width="300">
    </picture>
  </a>
</h1>

<h3 align="center">Remember the conversations you didn’t think to record.</h3>

<p align="center">
  Sondine runs quietly on your Mac and turns every Discord chat, WhatsApp call,
  video, or in-person talk into clear word-for-word notes, with who said what.
  Revisit an idea days later, or connect your AI agent to build on your
  discussions. Open source and local by default.
</p>

<p align="center">
  <a href="https://github.com/Synapsr/sondine/releases/latest"><b>Download for Mac</b></a>
  &nbsp;·&nbsp;
  <a href="https://sondine.app">sondine.app</a>
  &nbsp;·&nbsp;
  <a href="#pricing--cloud">Pricing</a>
  &nbsp;·&nbsp;
  <a href="docs/network.md">What leaves the Mac</a>
</p>

<p align="center">
  <a href="https://github.com/Synapsr/sondine/releases/latest"><img src="https://img.shields.io/github/v/release/Synapsr/sondine?label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GNU%20AGPL--3.0-blue" alt="License: GNU AGPL-3.0"></a>
  <a href="#download"><img src="https://img.shields.io/badge/macOS%2027-Apple%20Silicon-lightgrey?logo=apple" alt="macOS 27, Apple Silicon"></a>
  <a href="#connect-claude-cursor-or-your-ai-agent-local-mcp-quickstart"><img src="https://img.shields.io/badge/MCP-local%2C%20read--only-6f42c1" alt="Local MCP, read-only"></a>
  <a href="https://sondine.app"><img src="https://img.shields.io/badge/web-sondine.app-black" alt="sondine.app"></a>
</p>

<p align="center">
  <a href="https://sondine.app">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-demo-dark.webp">
      <img src="docs/images/hero-demo.webp" alt="Sondine in 25 seconds: every conversation remembered with no record button, any app, who said what, an idea found days later, an AI agent plugged in through MCP, and nothing leaving the Mac unless you choose" width="840">
    </picture>
  </a>
</p>

<p align="center">
  <sub>Free · Open source (AGPL-3.0) · Apple Silicon, macOS 27 · 32 GB to transcribe on the Mac</sub><br>
  <sub>If Sondine helps you, a ⭐ on GitHub helps others find it.</sub>
</p>

Sondine is an open-source, local-first auditory memory for macOS. It listens
to every audio source on your Mac (the microphone, calls, videos, meetings),
with no bot joining your calls, turns speech into searchable conversations
with their voices told apart, and keeps audio, transcripts and voices on your
own devices. Transcription runs on your Mac; an optional server can do it
instead, your own or Sondine Cloud, only once you choose it. An iPhone
companion records by hand and hands its recordings to the Mac.

## What it does

- **Captures** every input device and the Mac's own audio, credited to the
  app (or the browser tab) that played it, all day and not only in meetings.
  Calls of your iPhone and FaceTime are named as such, and the notch reminds
  you to tell the other person they are recorded.
- **Transcribes** French and English, and separates the voices, on your Mac.
  Name them, and after a few confirmed examples Sondine suggests or recognizes
  them in later conversations. Each person can have a photo, a color and a few
  words on who they are, which the journal and agents read.
- **Spells** your words your way: names and terms you add to the Vocabulary
  in Settings, and the people you named, replace a word the transcript heard
  that sounds the same. What was heard can always be brought back.
- **Annotates** a call, once you turn it on in Settings: hold ⌃ to draw on
  the screen, say “look here” or press ⌃⌥⌘A, and Sondine films the screen
  for those moments only, beside what was said. Turning it on asks for the
  Screen Recording permission, and only then; the film stays on your Mac and
  is kept 7 days after its last moment.
- **Groups** speech into conversations and short moments, with a daily
  journal and the commitments people made.
- **Searches** everything: words, people, apps, days and your own tags.
- **Exports** a conversation as Markdown, subtitles or JSON, and lets an
  agent read your memory through a local MCP server, off by default and
  read-only.
- **Backs up** all of Sondine to one `.sondine` file, protected by a passphrase
  unless you choose otherwise, and restores it after a reinstall or on another
  Mac. Models are downloaded again.

![Today: the day's conversations, calls and commitments](docs/images/today.png)

![A conversation, word for word, with its voices and tags](docs/images/episode.png)

The captures and the film show invented data.

## How it compares

|                                     | Sondine                                     | ElevenAI                                             | Granola                                   | Limitless                               | Meetily                                            |
| ----------------------------------- | ------------------------------------------- | ---------------------------------------------------- | ----------------------------------------- | --------------------------------------- | -------------------------------------------------- |
| No bot in your calls                | Yes                                         | Yes                                                  | Yes                                       | A pendant you wear                      | Yes                                                |
| Captures outside meetings           | Yes, every audio source of the Mac, all day | Meetings, in person too; dictation                   | Meetings                                  | Yes, in person, with the pendant        | Meetings                                           |
| Dictation in any app                | Yes, on your Mac, with a choice of models   | Yes                                                  | Yes (Voice Typing, in beta)               | Not stated                              | Not stated                                         |
| Speaker diarization, local and free | Yes                                         | Speaker labels; where they run, not stated           | No                                        | No                                      | In Pro only                                        |
| Local MCP server                    | Yes, read-only, free                        | Yes, read-only                                       | Remote server (`mcp.granola.ai`)          | Remote server (`api.limitless.ai`)      | Local, in Pro only                                 |
| Open-source license                 | GNU AGPL-3.0                                | No                                                   | No                                        | No                                      | MIT (Community edition)                            |
| Price                               | Free on your Mac; Cloud optional            | Free in early access (fair use); Enterprise on quote | Free (Basic), $14 or $35 per user a month | Pendant no longer sold (bought by Meta) | Free (Community), Pro $10 per user a month, yearly |

From each product's own pages in December 2026:
[Granola](https://www.granola.ai/pricing), [its MCP](https://www.granola.ai/mcp)
and [its Voice Typing](https://docs.granola.ai/help-center/voice-typing/intro),
[ElevenAI](https://elevenlabs.io/elevenai),
[Limitless](https://www.limitless.ai/) and [its developer page](https://www.limitless.ai/developers),
[Meetily](https://meetily.ai/pricing), [its diarization](https://meetily.ai/speaker-diarization)
and [its MCP](https://meetily.ai/mcp). Prices change: check them there.

## Connect Claude, Cursor or your AI agent (Local MCP Quickstart)

Sondine has a local MCP server, so Claude, Cursor, Codex or another agent can
search and read your memory. It is off until you turn it on, and read-only:
an agent cannot listen to the audio or change anything. It has no network
port: the agent starts a small relay inside Sondine's app
(`Sondine.app/Contents/Helpers/sondine-mcp`), which reaches Sondine through a
socket only your user can open. Each agent gets its own key, which you can
revoke at any time.

1. Open **Settings ▸ Agents** and turn on **Let agents read Sondine**, then
   **Allow**.
2. Under **Connect an agent**, choose the app:
   - **Claude** (the desktop app), **Cursor** or **Grok**: **Connect**.
     Sondine creates a key and adds a server named `sondine` to the app's own
     file (`~/Library/Application Support/Claude/claude_desktop_config.json`,
     `~/.cursor/mcp.json` or `~/.grok/config.toml`), keeps a copy of the
     previous file beside it (`.sondine-backup`), and touches nothing else.
     Reopen the app.
   - **Claude Code** or **Codex**: Sondine shows the command to paste in a
     terminal, with the agent's key in it. For Claude Code it reads:

     ```bash
     claude mcp add sondine --transport stdio --scope user -e SONDINE_TOKEN=sdn_… -- '/Applications/Sondine.app/Contents/Helpers/sondine-mcp'
     ```

     and for Codex:

     ```bash
     codex mcp add sondine --env SONDINE_TOKEN=sdn_… -- '/Applications/Sondine.app/Contents/Helpers/sondine-mcp'
     ```

   - **Another app**: name it, and Sondine gives the server to add under
     `mcpServers` in its JSON settings (or `mcp_servers` in TOML):

     ```json
     {
       "mcpServers": {
         "sondine": {
           "command": "/Applications/Sondine.app/Contents/Helpers/sondine-mcp",
           "args": [],
           "env": { "SONDINE_TOKEN": "sdn_…" }
         }
       }
     }
     ```

   Copy the command or the server from Settings, not from here: it holds the
   real key, shown only once, and the path of your copy of Sondine.

3. Ask your agent, for example: « What did I promise Camille this week? »

The agent sees these tools, all read-only:

| Tool                 | What it reads                                                                 |
| -------------------- | ----------------------------------------------------------------------------- |
| `get_status`         | Whether Sondine is listening, its permissions and audio tracks; no transcript |
| `get_day_overview`   | One day's conversations, moments, media and dictations                        |
| `list_episodes`      | The conversations of one day, with their people, tags and first words         |
| `get_episode`        | One conversation's transcript, whole or in windows of at most 30 minutes      |
| `get_context_item`   | A note, link, image or file you added to a conversation                       |
| `search_transcripts` | Full-text search over every transcript, or every recording with one tag       |
| `list_people`        | The people you named, and your own words on them                              |
| `get_person`         | One person and the conversations they are in                                  |
| `get_journal`        | One day's journal, each line citing the sentences it rests on                 |
| `list_commitments`   | Who promised what, to whom, by when                                           |

Settings ▸ Agents lists each agent's recent reads (which tool, which day,
conversation or person, never the words searched or read). What an agent reads
goes to its model's provider, under that provider's rules: Sondine cannot take
it back. [ADR 011](docs/decisions/011-agent-access.md) has the details.

## Pricing & Cloud

- **On your Mac** (Apple Silicon, macOS 27, 32 GB of memory): free, under the
  GNU AGPL-3.0, unlimited, with no account.
- **On your own Linux PC with an NVIDIA card** (`sondine-compute`, in this
  repository): free and open source. Your Mac sends it the audio of finished
  conversations and gets the text back
  ([how](docs/cloud/en/using-your-own-server.md)).
- **Sondine Cloud** (optional, Wave 1 beta, on a Synapsr server): 60 free
  minutes, with no card and no account. Then 19 € a month, VAT included, for
  40 hours at the Founder price, kept as long as the subscription lasts; the
  standard price is 29 € a month for the same 40 hours. 10 more hours cost
  10 €. Payment happens on Stripe's page in your browser; Sondine never talks
  to Stripe. Places are limited, and the app shows the share already taken
  ([how it works](docs/cloud/en/using-sondine-cloud.md)).

The Wave 1 beta is **not** zero data retention towards Synapsr: whoever
administers that server, software agents included, can technically reach the
audio and the text while it works on them. We give our word not to read or
listen, and nothing proves it to your Mac. If that is not enough, use your own
machine or stay on your Mac.

## Privacy

Sondine is local-first: audio, transcripts and voices stay on your devices,
and there is no Sondine account. The Mac app reaches the network only for
what you turn on or ask for:

- downloading a model you chose, from Hugging Face;
- checking for a new version on this project's GitHub releases, when you ask;
  with your yes to one question, also downloading and installing it by itself,
  signed and notarized versions only;
- syncing with an iPhone you paired, on your local network, or through
  Tailscale once you allow it;
- a discussion with an agent, or a journal written or checked by one, through
  your own Claude Code and your own subscription: what the agent reads goes to
  Anthropic, under the terms of your plan. The journal is written by a local
  model unless you choose Claude;
- transcription on another machine: the audio of finished conversations,
  voices and spoken names included, goes sealed to a computer of yours, or to
  Sondine Cloud, and the text comes back. Whoever administers that machine
  can technically reach both while it works on them (above);
- paying for Sondine Cloud, in your browser: a paid place is not anonymous to
  Synapsr, who can see the buyer's name, e-mail and address in Stripe;
- a problem report or a message, from Help ▸ Report a Problem…, through
  Gleap (EU region): once its window opens, Gleap gets an anonymous session it
  makes, the language, the platform (`desktop`), its SDK's version, your IP
  address and user agent; then what you write, attach or answer, and your
  e-mail if you type it. That window cannot read Sondine's memory: no
  conversation, transcript or technical log is attached, and a screenshot
  shows a blank page. Gleap keeps it until we delete it;
- anonymous statistics, once you said yes: one report of counts for each day
  Sondine ran, with no content, name, hour or identifier of you or your Mac
  ([what is in it](docs/analytics.md)).

Agents you connect to Sondine's local MCP server read your memory and may
forward it the same way; that server is off until you enable it. A backup is
a file you save where you choose; in an iCloud Drive folder, macOS uploads it.

[docs/network.md](docs/network.md) lists everything that leaves, to whom, and
what they keep; the rules and their reasons are in
[ADR 002](docs/decisions/002-local-only.md).

## Download

Get the notarized disk image from the
[latest release](https://github.com/Synapsr/sondine/releases/latest).
From there it keeps itself up to date, if you say yes to its question. Without
that yes it downloads nothing: look for a new version in Settings. A Homebrew
tap is on its way.

Requirements:

- a Mac with Apple Silicon and macOS 27;
- 32 GB of memory to transcribe on the Mac, the only size Sondine was measured
  and tested on.

With less memory, another machine can do the final transcription: a Linux PC
with an NVIDIA card and 32 GB of RAM
([how](docs/cloud/en/using-your-own-server.md)), or Sondine Cloud. This was
measured from a 32 GB Mac with an RTX 5080; Sondine has not been tried yet on
a Mac with less. Near-live text asks for 8 GB and the local journal for 16 GB,
both measured on 32 GB only. The first run asks where to transcribe, on this
Mac, on a computer of yours or on Sondine Cloud, and shows what that choice
needs before anything leaves the Mac.

The iPhone app is free on the
[App Store](https://apps.apple.com/app/id6833828045). Its test versions come
through TestFlight:
[join from your iPhone](https://testflight.apple.com/join/mF4T1Gyk).

## Build from source

You need Node 24.11 or later, pnpm 12, and Xcode with Swift 6.4 for the
native parts.

```bash
pnpm install        # also downloads Electron
pnpm check          # lint, format, typecheck and tests
native/scripts/fetch-models.sh
(cd native && swift build -c release && swift build)   # helpers, then the debug relays
pnpm dev            # the desktop app in development
```

A build without Apple's Developer ID for this project packages the app but
does not capture audio; capture work runs in development. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the details, and
[docs/architecture.md](docs/architecture.md) for how the pieces fit.

## License

Sondine is free software under the
[GNU Affero General Public License v3.0](LICENSE). [NOTICE](NOTICE) lists the
third-party assets that keep their own licenses (Nucleo icons, the Allo
font) and the additional permission that covers them, and the one that lets
the iPhone app reach Apple's App Store and TestFlight. Model weights are never
in this repository; each model keeps its own license.
