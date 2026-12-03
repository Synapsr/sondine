# 063 — The AI subscriptions already on the Mac, for « Demander » and the journal

Status: Proposed — 2026-12-03, a study, not merged, no product code. Would
amend ADR 027 (one provider) and ADR 028 (« Who writes it »), and rename a
part of Settings ▸ Agents (ADR 011, ADR 059).

## Context

Téo, 2026-12-03, testing 0.19 in Settings ▸ Journal du jour and Settings ▸
Agents (annotation `hexann-5`, seven frames):

- « Quand on va dans Daily Journal, c'est activé et on a un modèle Qwen. En
  même temps, on a une phrase qui dit écrit par Claude, chosen agent : c'est
  pas très clair. »
- « Dans Agents, on autorise les agents à lire Sondine, j'imagine que c'est
  la partie MCP, mais c'est pas très clair, je le déduis. Ensuite, connecter
  les agents : la partie MCP aussi. Mais la partie pour connecter un agent
  pour faire le journal, elle est où ? »
- « À l'instar de T3 Code : […] réutiliser les subs qu'on a déjà sur
  l'ordi, et pouvoir sélectionner. On peut connecter plusieurs subs
  différents, puis sélectionner quel modèle on veut pour le journal, etc.
  Nous, on indique quel modèle on recommande. »
- « Et dans la partie Ask, on peut sélectionner différents providers et
  différents modèles. »

What the frames show. Settings ▸ Journal du jour holds the journal's switch,
the line « Written by your Claude, chosen in Agents. When it doesn't answer,
this Mac writes meanwhile. Open Agents », and below it the Qwen 3.5 9B card,
installed and verified: two writers on one page, and the one that writes is
not the one shown. Settings ▸ Agents holds, in this order, « Let agents read
Sondine » (the MCP relay, ADR 011), « Connected agents » (opai, keys),
« Connect an agent », « Recent reads », then « Chat with an agent in
Sondine » with the Claude account line and « Sort again »: the subscription
that works _for_ Sondine sits at the bottom of a page about apps that read
Sondine from outside, under a title that says « agent » for both.

Two things share one word today:

1. **Apps that read Sondine** (ADR 011): Claude Code, Codex, opai, Grok…
   started by the user elsewhere, reading through `sondine-mcp` with an
   `sdn_` key. Sondine sends nothing; the app does.
2. **A subscription working for Sondine** (ADR 027, ADR 028): the user's
   own CLI, started by Sondine, for « Demander » (with Sondine's read-only
   tools through the same relay, `sdc_` key) and for the journal's text
   (`claude -p`, no tool, `claude-text.ts`). Only Claude today.

### What T3 Code does

Studied 2026-12-03 at `pingdotgg/t3code` `32a917c`, MIT (its name and
logos excluded, `TRADEMARK.md`; one vendored file Apache-2.0). No code
copied; ADR 027 studied `ad9e871`. Paths relative to the repository.

- **Ten drivers** (`apps/server/src/provider/builtInDrivers.ts:31-42`):
  Claude Code through `@anthropic-ai/claude-agent-sdk` (`ClaudeAdapterV2.ts`);
  Codex as `codex app-server` over JSON-RPC (`codexLaunchArgs.ts:20-28`);
  Cursor through `@cursor/sdk`; OpenCode as `opencode serve` over HTTP;
  **Antigravity** over ACP (`agy acp --gemini-dir … --app-data-dir
  antigravity-acp`, `antigravityAuthSupport.ts:575-597`); Kiro, Fx, Pi,
  Muse; and any agent of the public ACP registry. No Gemini CLI driver of its
  own: Google's models come through Antigravity.
- **Detection.** A binary path per provider, a bare name looked up on the
  `PATH` by default (`packages/contracts/src/settings.ts:657-663`);
  `claude --version`, `codex --version` then `codex app-server --help`
  (`CodexInstallation.ts:542-545`); a minimum version per provider in a
  manifest (`model-manifest.json`, claude `>=2.1.280`).
- **Already signed in.** Claude: the SDK's `initialize` with a prompt that
  never comes, so nothing reaches a model; `account.{email,
  subscriptionType, tokenSource, apiKeySource}` and `models`
  (`ClaudeProvider.ts:512-593`); unauthenticated when `tokenSource` is
  `none` and nothing else says otherwise (`:210-225`); the plan label from
  `subscriptionType` (`:111-176`). Codex: `account/read`, `type` `chatgpt`
  with `planType`, or `apiKey` (`CodexProvider.ts:763-770`).
- **Models.** Codex: `model/list`, paged (`CodexProvider.ts:521-536`).
  Claude: the SDK's `init.models`, merged with a bundled manifest that T3
  Code refreshes **from GitHub** (`ModelManifest.ts:29,257`), a network call
  Sondine would not make. Defaults per provider in
  `packages/contracts/src/model.ts:132-161` (Codex: the first preferred model
  `model/list` has, else its `isDefault`; Antigravity: the CLI's own).
- **Per conversation.** `ProviderModelPicker.tsx` in the composer, grouped by
  provider, with an effort column (`ComposerModelEffort.tsx`: effort, fast
  mode, service tier). The choice travels as `{ instanceId, model, options }`
  (`modelSelection.ts`); for Claude it becomes the SDK's `effort`, thinking
  and a `[1m]` suffix for the long context (`claudeModelOptions.ts:32-85`);
  for Codex `turn/start`'s `model`, `effort`, `serviceTier`
  (`CodexAdapterV2.ts:1033-1058`).
- **Settings.** One card per provider instance (`ProviderInstanceCard.tsx`):
  icon, name, version, an « Enable » switch, a status line (« Authenticated ·
  Max », « Not found », « Unauthenticated », `providerStatus.ts:65-124`), the
  binary path, home folder and launch arguments, custom models, sign in and
  out.
- **Tools.** Coding agents: four modes from `approval-required` to
  `full-access` (the default), mapped to Codex's sandbox and approvals and to
  Claude's permission modes (`CodexAdapterV2.ts:869-916`,
  `ClaudeAdapterV2.ts:3916-3962`). Nothing there removes a provider's
  built-in tools: that part is Sondine's own.

Taken: the picker grouped by provider with effort beside it, the status
line per provider, a minimum version per provider. Not taken: a manifest
fetched from the network, sign-in from Sondine, launch arguments the user
can edit (they could undo the locks).

### The CLIs on Téo's Mac (2026-12-03, `--help` and local commands only)

Nothing was sent to a model; no sign-in was read beyond what the CLIs print
about themselves (`claude auth status`, `codex login status`), and no token.

| CLI                      | Where                                                  | Version             | Signed in                                                                                                                            |
| ------------------------ | ------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code              | `~/.local/bin/claude`                                  | 2.1.322             | `claude auth status --json`: `loggedIn`, `authMethod`, `email`, `orgName`, `subscriptionType`, `planTier` (Max), `analyticsDisabled` |
| Codex CLI                | `~/.local/bin/codex` **and** `/opt/homebrew/bin/codex` | 0.171.0 and 0.148.0 | `codex login status`: « Logged in using ChatGPT »                                                                                    |
| Antigravity CLI (Google) | `~/.local/bin/agy`                                     | 1.5.16              | not checked (no status command; `--login` is interactive)                                                                            |
| Gemini CLI               | not installed (`~/.gemini` holds Antigravity's folder) | —                   | —                                                                                                                                    |
| Grok CLI                 | `~/.local/bin/agent`                                   | 1.0.92              | not studied                                                                                                                          |
| OpenCode                 | `/opt/homebrew/bin/opencode`                           | 2.3.2               | not studied                                                                                                                          |

Two Codex binaries answer on this Mac: whichever comes first on the login
shell's `PATH` wins. Detection must show the path and the version it found
(ADR 027 already shows the folder the sign-in was read from).

#### Claude Code 2.1.322

- **« Demander »: yes, measured** (ADR 027): `--tools ""`,
  `--strict-mcp-config`, `--setting-sources ""`, `--mcp-config` with
  `sondine-mcp` alone, `--allowedTools` set to Sondine's tools,
  `--permission-mode dontAsk`, `--permission-prompts none`,
  `--disable-slash-commands`, `--no-session-persistence`. New since 2.1.321:
  `--restricted` (« removes the built-in tools that run commands or code
  […] and WebFetch unless --tools names them, and ignores user, project and
  local settings files […] confines the file tools to the working
  directories, refuses bypassPermissions »). It adds a second lock that does
  not depend on `--tools ""` alone: worth adding to
  `CLAUDE_LOCKED_ARGUMENTS` once measured. `--bare` is not usable: it never
  reads the OAuth sign-in, so a subscription would not work.
- **Journal: yes, built** (`createClaudeTextEngine`): `-p`, `--json-schema`
  (the answer comes back through the one `StructuredOutput` tool), no MCP
  server.
- **Signed in, which account**: today the `initialize` control request
  (ADR 027); `claude auth status --json` gives the same without opening a
  session, including `subscriptionType` and whether it is an API key.
- **Models**: the `initialize` answer (`models` with their effort levels);
  `--model` takes an alias (`sonnet`, `opus`, `haiku`, `fable`) or a full id;
  `--effort low|medium|high|xhigh|max`.

#### Codex CLI 0.171.0

- **Journal (text, no tool)**: `codex exec --ephemeral --ignore-user-config
  --skip-git-repo-check --sandbox read-only --output-schema <file> -m
  <model> -c model_reasoning_effort=<effort> -c approval_policy="never"
  --json`, run in an empty private folder, plus every tool feature off (next
  point). `--ignore-user-config` drops `~/.codex/config.toml` (the user's
  MCP servers, profiles, instructions) while « auth still uses
  `CODEX_HOME` », which is exactly the subscription without the setup.
- **What changed since ADR 027** (measured on 0.144.4): `codex features
  list` on 0.171 lists, among others, `shell_tool`, `unified_exec`,
  `view_image`, `image_generation`, `apps`, `plugins`, `browser_use`,
  `computer_use`, `in_app_browser`, `goals`, `sleep_tool`, `tool_suggest`,
  `code_mode_host`, `skill_search`, each one `--disable <name>` away.
  `view_image`, the tool ADR 027 could not remove, is now a feature flag,
  and the shell is never registered when `shell_tool` is off
  (`codex-rs/core/src/tools/spec_plan.rs`, `add_shell_tools` returns
  early). `web_search = "disabled"` removes web search.
- **What still blocks**: `apply_patch` (writes files) has no switch; it is
  registered whenever the model's metadata names an `apply_patch_tool_type`
  (same file). The only way around found is overriding model metadata with
  `model_catalog_json`: undocumented for that purpose, and a lock Sondine
  would have to rebuild for every model. With `--sandbox read-only` and an
  empty folder a patch would be refused, but the rule is « no other tool »,
  not « a tool that fails ». The list also changes every week.
- **« Demander »**: `codex mcp-server` is gone (removed 2026-09-05);
  `codex app-server` (JSON-RPC over stdio) with
  `thread/start` `{ config, sandbox, approvalPolicy, baseInstructions,
  ephemeral, model }`; the same features off, `mcp_servers` holding only
  `sondine-mcp`. **Excluded from both uses until the tool-list test below
  passes** on the CLI version found, which today it cannot (`apply_patch`).
  The adapter of 2026-11-09 stays on `t3/agent-chat-codex`.
- **Signed in, which account**: `codex login status` (exit code and the
  kind: ChatGPT or API key); `account/read` on the app server (plan type,
  email, workspace); `account/rateLimits/read` for limits.
- **Models**: `model/list` on the app server: `id`, `displayName`,
  `isDefault`, `hidden`, `supportedReasoningEfforts`,
  `defaultReasoningEffort`, `serviceTiers` (schema from `codex app-server
  generate-json-schema`, generated locally).

#### Antigravity CLI 1.5.16 (Google, in place of Gemini CLI here)

- `-p`, `--output-format json|stream-json`, `--json-schema`, `--model`,
  `--effort`, `--mode accept-edits|auto|plan`, `--sandbox` (« terminal
  restrictions »), `--settings` (a JSON of `settings.json` keys, for the
  session only), `agy models`, `agy acp` (Agent Client Protocol, with
  `--disable-telemetry`).
- No flag removes its built-in tools, none keeps only the MCP servers given
  (`--strict-mcp-config`'s equivalent), and `--help` documents no settings
  key that does. **Excluded from both** until one exists and passes the
  proof: even the journal's requests carry whole transcripts, and a
  transcript that addresses the model could reach a shell.

#### Gemini CLI (not installed here; from its documentation)

Google ended « Login with Google » for Gemini CLI on 2026-06-18, for the
free Code Assist for individuals and for Google AI Pro and Ultra; it points
personal accounts to Antigravity CLI. Only a Gemini API key, Vertex or a
Code Assist Standard/Enterprise licence still drive it. Its tools could be
removed (a policy rule `decision = "deny"` « completely excludes » a tool;
`tools.core` is an allowlist; `--allowed-mcp-server-names`), but no
subscription is left to reuse, and a key bills by use, which ADR 027
already declined. **Not offered.**

### What each provider does with the data

Read 2026-12-03 from the vendors' pages (Sources). The consent line per
provider and per kind of account the CLI reports:

| Provider, account                          | Trained on?                                                           | Kept                                                           | Sondine can turn off                                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic, Claude Pro/Max/Ultra (consumer) | Only if « Help improve Claude » is on; it covers Claude Code sessions | 5 years with it on, 30 days off; flagged content up to 2 years | Telemetry, error reports, feedback (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, already set, ADR 027); not the training setting, which is the user's at claude.ai |
| Anthropic, Team/Enterprise or API key      | No (commercial terms)                                                 | 30 days; zero retention possible on Enterprise                 | Same                                                                                                                                                              |
| OpenAI, ChatGPT Plus/Pro                   | **Yes by default**; Codex follows « Improve the model for everyone »  | Until deleted, then 30 days; Codex not named                   | `analytics.enabled=false`, no `[otel]`, `history.persistence="none"`, `--ephemeral`                                                                               |
| OpenAI, Business/Enterprise/Edu            | No by default                                                         | Workspace policy                                               | Same                                                                                                                                                              |
| Google, Gemini CLI personal                | Sign-in ended 2026-06-18                                              | —                                                              | —                                                                                                                                                                 |
| Google, Antigravity                        | Not studied                                                           | Not studied                                                    | `--disable-telemetry` (ACP)                                                                                                                                       |

Neither Anthropic's nor OpenAI's page says which way the training setting
is for a given account, and no CLI reports it: the dialog can only say « si
… est activé dans vos réglages chez Anthropic », with the link. For OpenAI
consumer accounts the honest line is « peut servir à entraîner leurs modèles,
sauf si vous l'avez désactivé ».

## Decision (proposed)

### Two things, two names

- **« IA » (« AI »)**, a new page in Settings: the subscriptions on this
  Mac that work _for_ Sondine: which ones are on, who writes the journal,
  who answers in « Demander » by default.
- **« Apps connectées » (« Connected apps »)**, today's Agents page without
  the discussion: apps that read Sondine from outside through MCP. « Laisser
  des apps lire Sondine », « Connecter une app ». The settings search keeps
  « agent », « MCP », « Claude Code », « Codex » as words for both pages
  (`settings-index.ts`).

### A provider is offered only if Sondine can prove what it may do

The ADR 027 rule, now per provider and per CLI version, and per use:

| Use          | What must be true                                                                                         | How it is proven                         |
| ------------ | --------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Journal      | The model is offered **no tool** but the one carrying the schema, if the CLI needs one                    | Tool-list test                           |
| « Demander » | The model is offered **Sondine's read-only tools and nothing else**; no user MCP server, no built-in tool | Tool-list test                           |
| Both         | Nothing written to the user's history or sessions; no API key used in place of the subscription           | File-list check, env allowlist (ADR 027) |

**The tool-list test**, which needs no model and sends nothing: start the CLI
with Sondine's exact arguments, pointed at a local mock of the provider's API
on 127.0.0.1 (`ANTHROPIC_BASE_URL` for Claude; for Codex a
`model_providers.mock` with `base_url` and `wire_api`), and read the `tools` the CLI
puts in its first request. The test passes when that list equals the
expected one, name for name. It runs opt-in, like `pnpm test:native`,
against the CLI found on the Mac (`pnpm test:providers`), and at detection
time in the app, once per CLI version, before the provider can be turned
on: a CLI update that brings a new tool shows the provider as
« Non compatible avec cette version » until it passes again. The tripwire
(ADR 027) stays in every session.

Limit of the test: a mock provider is reached through the API-key path, and
a CLI may add tools only for a signed-in subscription (Codex's ChatGPT
`apps`). Each such tool is turned off by name as well, and the tripwire
watches for any tool call that is not Sondine's.

| Provider               | Journal     | « Demander » | Why                                                      |
| ---------------------- | ----------- | ------------ | -------------------------------------------------------- |
| Claude Code ≥ 2.1.319  | Yes (built) | Yes (built)  | Measured (ADR 027)                                       |
| Codex CLI 0.171        | Not yet     | Not yet      | Shell and images now removable; `apply_patch` is not     |
| Gemini CLI             | No          | No           | No personal sign-in since 2026-06-18; a key bills by use |
| Antigravity CLI        | No          | No           | No way to remove built-in tools                          |
| Cursor, OpenCode, Grok | Later       | Later        | Same rule; not studied                                   |

### Settings ▸ IA (mock-up)

```
IA

Vos abonnements
  Claude Code   vous@exemple.fr · Max · 2.1.322     [ ●  ]
  Codex         ChatGPT · 0.171.0         Pas encore  (i)
  Antigravity   1.5.16                    Pas encore  (i)

Journal         Claude · Sonnet  ★                  [ ▾ ]
                Sinon : ce Mac, Qwen 3.5 9B
Demander        Claude · Sonnet · Moyen             [ ▾ ]
```

- A provider's row: its name, the account and plan its CLI reports, the
  version; its switch opens that provider's consent (below). « (i) » says
  why one is not offered, in one sentence. Not installed: not listed;
  « Vérifier à nouveau » at the end of the list.
- « Journal »: a menu of the models of the providers that are on, plus
  « Ce Mac »; ★ marks Sondine's recommendation, never chosen in place of the
  user's choice. « Sinon : ce Mac » says who writes when the provider does
  not answer (ADR 028).
- « Demander »: the default for a new discussion. The composer can change
  it per discussion.

### Settings ▸ Journal du jour (mock-up)

```
Journal du jour                                   [ ●  ]
Résumé et engagements, écrits quand le Mac est libre.

Écrit par       Claude · Sonnet                [ Changer ]
En secours      Qwen 3.5 9B · installé                (i)
```

One writer named on one line; the local model is « en secours », its card
behind « (i) » or folded. « Changer » opens Settings ▸ IA on « Journal ».
With no provider on: « Écrit par : ce Mac (Qwen 3.5 9B) » and the card as
today.

### Settings ▸ Apps connectées (today's Agents)

```
Apps connectées
Laisser des apps lire Sondine (MCP)               [ ●  ]
  opai          Lu hier, 18:09                  Révoquer
  1 clé révoquée                                   Voir
Connecter une app                              [ Connecter ]
Lectures récentes                                  Voir
```

### « Demander »: the provider and the model in the composer

```
┌───────────────────────────────────────────────────────┐
│ Posez une question…                                   │
│                                                       │
│ [ Claude · Sonnet ▾ ]  [ Moyen ▾ ]               (↑)  │
└───────────────────────────────────────────────────────┘
  ▾ Claude          Sonnet ★ · Opus · Haiku
    Codex           <models from model/list>
```

- Grouped by provider, only those turned on; the models each CLI lists;
  effort as the CLI offers it (`supportedReasoningEfforts`, Claude's
  levels). ★ is the recommendation.
- Changing the **model** keeps the discussion (ADR 027: a new session, told
  what was said). Changing the **provider** starts a new discussion: the
  earlier messages would otherwise leave for a second company the user did
  not write to.

### Consent: one per provider

- `chat.consent` (version 2) becomes `ai.consent`, one entry per provider:
  `{ provider, version, accountKind }`. A v2 yes is migrated as `{ claude,
  2, <the kind its account had> }`: nobody who accepted Claude is asked
  again. A v1 yes stays v1 (ADR 027: no journal until « Voir et accepter »).
- Each provider's dialog says the same four points as today (what leaves,
  the journal, the limits, how to turn it off), with that company's name and
  one line on what it does with the data **for the kind of account the CLI
  reports** (consumer, business, API key), from the table above. A change of
  account kind (a Plus becoming a Business sign-in, a key in place of a
  subscription) asks again, since that line is no longer true.
- Turning a provider off ends its sessions and its journal requests at once,
  as today for Claude.

### The anonymous report (ADR 042)

No field and no name. ADR 042 forbids a name that is « a provider or a
choice few people make »: the new procedures (`ai.status`,
`ai.setProvider`, `ai.setJournalModel`, `ai.setAskDefault`) are `never` in
`USAGE_RULES`, and the existing `chat_*` names keep counting the same
actions whatever the provider. Counting providers would be a new version of
the question, and is not proposed.

### Recommended models

- **Claude, journal: Sonnet** (ADR 028: 84 titles that say more against
  Haiku's 49, as well supported, half the time; the commitments' summaries, 60 %
  against 56 %, a measurement this study did not find written in ADR 028
  on `main`). **Claude, « Demander »: Sonnet**, the same default; Opus
  offered, never proposed in its place (a Max plan's limits go faster).
  Haiku is not proposed: weaker on both, and the journal's long transcripts
  are where it lost.
- **Others: no ★ until measured.** A provider that passes the tool-list test
  gets its recommendation from the bench, never from its default model.
- **Measuring with the bench, on Téo's Mac only.** `sondine-bench journal
  run` and `briefs` already take `--engine llama|claude`; a provider adapter
  in `packages/engines` (the same one the app uses) adds `--engine codex`
  etc. Same requests, same days, results under `--out` outside the
  repository, judged by a model that did not write, as for Sonnet and Haiku
  (ADR 028, « Who writes it »); only counts are committed
  (`bench/results/`). It sends Téo's transcripts to that provider: one run per
  provider, with his yes each time. The synthetic conversations of the
  journal fixtures (`bench`'s ten) can be run first, with nothing of his.

## For 0.19: clearer sections in less than an hour (in #80)

Words and order only, no new procedure, no new setting:

1. Settings ▸ Agents, the discussion first, under a part title: « Claude
   dans Sondine » (« Claude in Sondine »), with the switch renamed « Demander
   et journal avec Claude », and the account line beside it.
2. Then a part titled « Apps qui lisent Sondine (MCP) »: « Laisser des apps
   lire Sondine », « Apps connectées », « Connecter une app », « Lectures
   récentes ».
3. Settings ▸ Journal du jour: « Écrit par Claude · Sonnet. S'il ne répond
   pas, ce Mac écrit (Qwen). Changer dans Agents » when Claude writes, and
   the Qwen card under a small title « En secours ».

About 45 minutes with the French and English strings, `settings-index.ts`,
the existing tests' expected strings and a `changes/` note. It blocks
nothing: the IA page later moves part 1 out of Agents.

## Pull requests

0.19 ships without this. Estimates are for one agent with review.

| #   | PR                    | What                                                                                                                                                                                                                            | Size                      |
| --- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 0   | In #80                | The clearer sections above, words only                                                                                                                                                                                          | < 1 h                     |
| 1   | `providers-contract`  | `AssistantProviderId` beyond `claude`; `detect` per provider (path, version, account kind, models, efforts); `claude auth status --json` for the account without a session; `--restricted` measured and added to Claude's locks | 1 day                     |
| 2   | `providers-tool-test` | `pnpm test:providers`: each CLI against a local mock of its API, its first request's `tools` compared with Sondine's list; the same check in core at detection, once per CLI version                                            | 1 day                     |
| 3   | `settings-ai-page`    | Settings ▸ IA (providers, journal writer, « Demander » default), Journal du jour's one line, Agents renamed « Apps connectées »; `ai.consent` per provider migrated from `chat.consent` v2; procedures `never` in `USAGE_RULES` | 1.5 days                  |
| 4   | `ask-model-picker`    | The composer's provider, model and effort menu; a new discussion on a provider change                                                                                                                                           | 1 day                     |
| 5   | `codex-provider`      | When PR 2 passes for Codex: the journal by `codex exec`, then « Demander » by `codex app-server` (from `t3/agent-chat-codex`); bench `--engine codex`                                                                           | 2-3 days, waits on OpenAI |

PRs 1 to 4 are worth doing with Claude alone: the page is clearer and the
picker gives Sonnet, Opus and effort in « Demander ». About 4.5 days.

## Questions for Téo

1. Only Claude passes the rule today (Codex keeps `apply_patch`, Gemini CLI
   lost personal sign-in, Antigravity cannot remove its tools). Build the
   IA page and the picker now for Claude alone, or wait for a second
   provider?
2. Codex for the journal only, with `apply_patch` still offered but
   refused by a read-only sandbox in an empty folder: acceptable, or keep
   « no other tool » strict?
3. Changing provider in a discussion: a new discussion (proposed), or carry
   the earlier messages to the second company after a warning?

## Sources

- T3 Code, `github.com/pingdotgg/t3code` at `32a917c` (files cited above).
- CLIs on Téo's Mac, 2026-12-03: `claude --help`, `claude auth status
  --help` (2.1.322); `codex --help`, `codex exec --help`, `codex login
  --help`, `codex features list`, `codex app-server --help`, `codex
  app-server generate-json-schema` (0.171.0); `agy --help`, `agy help
  models|mcp|acp` (1.5.16).
- Codex source, `openai/codex` main at `497e913`:
  `codex-rs/core/src/tools/spec_plan.rs`, `codex-rs/exec/src/cli.rs`,
  `codex-rs/app-server-protocol/src/protocol/v2/account.rs`; removal of
  `codex mcp-server`, commit `531f383` (2026-09-05).
- Gemini CLI, `google-gemini/gemini-cli` main at `d2d10b9`:
  `docs/cli/cli-reference.md`, `docs/reference/configuration.md`,
  `docs/reference/policy-engine.md`, `docs/cli/sandbox.md`.
- Anthropic: https://code.claude.com/docs/en/data-usage ;
  https://privacy.claude.com/en/articles/10023548-how-long-do-you-store-my-data ;
  https://privacy.claude.com/en/articles/10023580-is-my-data-used-for-model-training ;
  https://www.anthropic.com/news/updates-to-our-consumer-terms
- OpenAI: https://help.openai.com/en/articles/7730893-data-controls-faq ;
  https://help.openai.com/en/articles/8983778-chat-and-file-retention-policies-in-chatgpt ;
  https://learn.chatgpt.com/docs/config-file/config-reference ;
  https://learn.chatgpt.com/docs/agent-approvals-security
- Google: https://geminicli.com/docs/resources/tos-privacy/ ;
  https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals ;
  https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/
