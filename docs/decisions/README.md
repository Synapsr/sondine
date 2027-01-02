# Decisions

Read the relevant decisions before structural work. Record a new one when a
choice will matter to a future agent; mark replaced decisions as superseded
and link the replacement.

| #                                           | Decision                                                                | Status   |
| ------------------------------------------- | ----------------------------------------------------------------------- | -------- |
| [001](001-stack.md)                         | Initial stack                                                           | Proposed |
| [002](002-local-only.md)                    | Local only (telemetry amended by 042, Gleap by 051)                     | Proposed |
| [003](003-process-architecture.md)          | Process architecture                                                    | Proposed |
| [004](004-capture-and-attribution.md)       | Capture, sources, and app attribution                                   | Proposed |
| [005](005-swappable-engines.md)             | Swappable engines chosen by local benchmarks                            | Proposed |
| [006](006-data-model.md)                    | Recordings, interpretations, assertions, and people are separate        | Proposed |
| [007](007-conversations-and-moments.md)     | Conversations and moments                                               | Proposed |
| [008](008-mobile-lan-sync.md)               | iPhone companion: pairing and sync                                      | Accepted |
| [009](009-icons-and-fonts.md)               | Icons and fonts in a public repository                                  | Proposed |
| [010](010-build-signing-hardening.md)       | Build, signing, and hardening                                           | Proposed |
| [011](011-agent-access.md)                  | Agent access through MCP                                                | Proposed |
| [012](012-third-parties-and-biometrics.md)  | Third parties and biometric data                                        | Proposed |
| [013](013-storage-location.md)              | Storage location                                                        | Proposed |
| [014](014-feature-priorities.md)            | Feature priorities beyond capture and search                            | Accepted |
| [015](015-audio-retention.md)               | Audio retention                                                         | Accepted |
| [016](016-transcription-pipeline.md)        | Transcription pipeline (M1)                                             | Proposed |
| [017](017-undo.md)                          | Undo and redo of the user's edits                                       | Accepted |
| [018](018-engine-defaults.md)               | First engine defaults per pipeline profile                              | Proposed |
| [019](019-near-live-text.md)                | Near-live text                                                          | Accepted |
| [020](020-dictation-apps.md)                | Dictation apps                                                          | Accepted |
| [021](021-audio-import.md)                  | Audio import                                                            | Accepted |
| [022](022-foreground-app.md)                | The app in front while something was said                               | Accepted |
| [023](023-browser-pages.md)                 | Which web page a browser plays                                          | Accepted |
| [024](024-conversation-context.md)          | Context added to a conversation                                         | Accepted |
| [025](025-people-merge-and-call-context.md) | Merging people, and call context                                        | Accepted |
| [026](026-per-app-taps.md)                  | A tap per app playing sound                                             | Accepted |
| [027](027-agent-chat.md)                    | Talking with an agent in Sondine                                        | Accepted |
| [028](028-daily-journal.md)                 | Daily journal and commitments                                           | Accepted |
| [029](029-private-zones.md)                 | Private zones: what Sondine listens to, transcribes and keeps           | Accepted |
| [030](030-voice-confidence.md)              | Voice confidence, and recognized voices                                 | Accepted |
| [031](031-iphone-app-stack.md)              | iPhone app: SwiftUI, in this repository, through TestFlight             | Accepted |
| [032](032-phone-recordings.md)              | Phone recordings: made by hand, one file, the Mac's import              | Accepted |
| [033](033-graphical-editor.md)              | Graphical's theme editor, in development only                           | Accepted |
| [034](034-voice-read.md)                    | The voice read: the user's voice from the first day                     | Accepted |
| [035](035-self-playback-echo.md)            | Sondine's own echo, by its reference                                    | Accepted |
| [036](036-call-offer-during-pause.md)       | A notification when a call starts                                       | Accepted |
| [037](037-ux-redesign.md)                   | UX redesign: action levels, text budget, motion, one way                | Accepted |
| [038](038-voices-by-person-and-merging.md)  | An episode's voices by person, and merging two voices                   | Accepted |
| [039](039-episode-tags.md)                  | Tags on recordings, and a phone note read as a note                     | Accepted |
| [040](040-remote-compute.md)                | Calcul hors du Mac : notre cloud ou le vôtre                            | Accepted |
| [041](041-open-source-publication.md)       | Publishing the source under Synapsr                                     | Accepted |
| [042](042-usage-statistics.md)              | Anonymous usage statistics, by consent, and a diagnostic                | Accepted |
| [043](043-site.md)                          | The site in a repository of its own                                     | Accepted |
| [044](044-ending-an-episode.md)             | Ending an ongoing episode by hand                                       | Accepted |
| [045](045-automatic-updates.md)             | Sondine updates itself, with a yes                                      | Accepted |
| [046](046-vocabulary.md)                    | The Vocabulary, and the journal's model for look-alikes                 | Accepted |
| [047](047-cloud-billing.md)                 | Payer le Cloud Sondine depuis l'app                                     | Accepted |
| [048](048-backup-and-restore.md)            | A whole backup in one file, and its restore                             | Accepted |
| [049](049-flow-lab.md)                      | The flow lab: every journey's steps, in development only                | Accepted |
| [050](050-people-profiles.md)               | A person's profile: a photo, a colour, a few words                      | Accepted |
| [051](051-gleap-feedback.md)                | Gleap for reports, ideas and messages                                   | Accepted |
| [052](052-agent-panel-scope-and-size.md)    | The agent panel: a conversation's own by default, sized by hand         | Accepted |
| [053](053-context-through-the-notch.md)     | Context through the notch: drop files, or ⌘V on the island              | Accepted |
| [054](054-playback-level-match.md)          | Playback levels: each track brought to its speech level                 | Accepted |
| [055](055-call-echo-cancellation.md)        | The far voice taken out of a call's microphone, after the call          | Accepted |
| [056](056-dictation-by-sondine.md)          | Dictation by Sondine: hold a key, speak, the text at the cursor         | Accepted |
| [057](057-landing-look-in-the-app.md)       | The landing's look in the app, less text, help behind a click           | Accepted |
| [058](058-the-macs-language.md)             | Sondine speaks the Mac's language, unless the user chose one            | Accepted |
| [059](059-settings-redesign.md)             | Settings: a search, a sidebar, each setting found and lit               | Accepted |
| [060](060-shortcuts-in-settings.md)         | Every shortcut of the app in one registry, chosen in Settings           | Accepted |
| [061](061-calls-from-any-app.md)            | A call is any app that listens while it plays, and keeps its speech     | Accepted |
| [062](062-light-transcription.md)           | A light transcription on this Mac, under 32 GB                          | Accepted |
| [063](063-ai-subscriptions.md)              | AI subscriptions on the Mac, for « Demander » and the journal           | Accepted |
| [064](064-dictation-cleanup.md)             | Dictation cleanup: the text tidied before it is pasted, on request      | Accepted |
| [065](065-annotating-a-call.md)             | Annotating a call: the screen filmed while you speak, ⇧ to draw         | Proposed |
| [066](066-dicow-compute-engine.md)          | DiCoW + Nemotron-3-Diarization as a lightweight compute engine          | Proposed |
| [067](067-dicow-on-this-mac.md)             | DiCoW on this Mac: the efficient transcription (replaces 062's engines) | Proposed |
| [068](068-live-voices.md)                   | Live voices: who is speaking, in the near-live text                     | Proposed |
