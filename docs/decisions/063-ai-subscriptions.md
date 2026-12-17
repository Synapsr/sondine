# 063 — The AI subscriptions already on the Mac, for « Demander » and the journal

Status: Accepted — 2026-12-03 (Téo's answers below). Amends ADR 027 (Codex,
Antigravity and Cursor allowed, confined; the account's kind told in the
consent dialog) and ADR 028
(the journal's model is its own setting), and moves « Claude dans Sondine »
from Settings ▸ Agents to a page « IA » (ADR 059).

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
  The adapter of 2026-11-09 stays on `t3/agent-chat-codex`. Measured
  2026-12-05: every model of the catalog is `code_mode_only`, so an MCP
  server's tools reach the model only from code mode's `exec` (JavaScript
  run by a host process of its own), which the journal's lock turns off.
  « Demander » turns it on, confined (below, « Codex in « Demander » »).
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
  key that does. Excluded from both until one passed the proof (2026-12-03).
  A custom agent does it (2026-12-05, « Antigravity for the journal,
  confined » below): the journal comes back with it; « Demander » follows.

#### Gemini CLI (not installed here; from its documentation)

Google ended « Login with Google » for Gemini CLI on 2026-06-18, for the
free Code Assist for individuals and for Google AI Pro and Ultra; it points
personal accounts to Antigravity CLI. Only a Gemini API key, Vertex or a
Code Assist Standard/Enterprise licence still drive it. Its tools could be
removed (a policy rule `decision = "deny"` « completely excludes » a tool;
`tools.core` is an allowlist; `--allowed-mcp-server-names`), but no
subscription is left to reuse, and a key bills by use, which ADR 027
already declined. **Not offered.**

#### Cursor (not installed here; from its documentation, 2026-12-03)

Cursor's documentation now redirects to Grok Build's (`docs.grok.com`); its
staff say the `cursor-agent` CLI stays (forum, 2026-09-10). On this Mac
`agent` is Grok's CLI, not Cursor's.

- **Headless**: `cursor-agent -p --output-format text|json|stream-json`; no
  output against a JSON schema.
- **Tools**: no documented way to offer only one MCP server's tools; Ask mode
  still reads, searches and calls MCP tools. The `@cursor/sdk` (proprietary,
  © Anysphere, what T3 Code uses) documents `tools: []` as « no built-in
  tools, so the model can only respond with text », and `tools` as an
  allowlist with `mcp` as a group; all inference goes through Cursor's
  backend, so the tool list sent to the model is not visible to Sondine.
- **Data**: with Privacy Mode on, no training and zero retention at the
  model providers; on by default for teams, opt-in for individuals; off,
  « we may use and store codebase data, prompts… » to train. Nothing says
  whether it covers the CLI.

### What each provider does with the data

Read 2026-12-03 from the vendors' pages (Sources). The consent line per
provider and per kind of account the CLI reports:

| Provider, account                          | Trained on?                                                                                               | Kept                                                           | Sondine can turn off                                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic, Claude Pro/Max/Ultra (consumer) | Only if « Help improve Claude » is on; it covers Claude Code sessions                                     | 5 years with it on, 30 days off; flagged content up to 2 years | Telemetry, error reports, feedback (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, already set, ADR 027); not the training setting, which is the user's at claude.ai |
| Anthropic, Team/Enterprise or API key      | No (commercial terms)                                                                                     | 30 days; zero retention possible on Enterprise                 | Same                                                                                                                                                              |
| OpenAI, ChatGPT Plus/Pro                   | **Yes by default**; Codex follows « Improve the model for everyone »                                      | Until deleted, then 30 days; Codex not named                   | `analytics.enabled=false`, no `[otel]`, `history.persistence="none"`, `--ephemeral`                                                                               |
| OpenAI, Business/Enterprise/Edu            | No by default                                                                                             | Workspace policy                                               | Same                                                                                                                                                              |
| Google, Gemini CLI personal                | Sign-in ended 2026-06-18                                                                                  | —                                                              | —                                                                                                                                                                 |
| Google, Antigravity                        | Only if Antigravity's telemetry is on (a setting kept with the account, always off for business accounts) | Not said                                                       | Its telemetry and updater refused at the gate (below)                                                                                                             |

Neither Anthropic's nor OpenAI's page says which way the training setting
is for a given account, and no CLI reports it: the dialog can only say « si
… est activé dans vos réglages chez Anthropic », with the link. For OpenAI
consumer accounts the honest line is « peut servir à entraîner leurs modèles,
sauf si vous l'avez désactivé ».

## Téo's answers (2026-12-03)

1. Build the « IA » page and the model choice in « Demander » now, **for
   Claude alone**.
2. **Codex: no, anywhere**: neither the journal nor « Demander ». Gemini CLI
   and Antigravity stay out for the reasons above.
3. Changing provider mid-discussion does not arise with one provider; the
   rule below (a new discussion) is kept for later.

Later the same day, testing the IA page (annotation `hexann-6`), Téo replaced
answer 2: « Quand quelqu'un décide de connecter son IA, il sait que ses
données peuvent être envoyées à ChatGPT dans ce cas-là, mais il veut
l'utiliser pour avoir une meilleure intelligence. » **Codex, Antigravity
(what he means by Gemini: Google's latest models) and Cursor are allowed for
« Demander » and the journal, at the user's choice.** The consent says, per
provider, where the data goes and what is done with it for the kind of
account. What does not change is safety: a transcript is what people said,
data and never instructions (ADR 027), so a provider whose tools cannot all
be removed is **confined** (below).

## Decision

### Who is offered, and how

| Provider              | Journal and « Demander »         | How                                                                                         |
| --------------------- | -------------------------------- | ------------------------------------------------------------------------------------------- |
| Claude Code ≥ 2.1.322 | Yes                              | Its tools removed by its flags, proven by the tool-list check (below)                       |
| Codex CLI             | Yes (2026-12-05)                 | Confined: what its options remove, the rest pinned and held by the sandbox and the tripwire |
| Antigravity CLI       | « Bientôt », a change of its own | Confined, through ACP; Google's models                                                      |
| Cursor                | « Bientôt », a change of its own | Confined; the CLI or `@cursor/sdk` (proprietary), to be decided in its change               |
| Gemini CLI            | No                               | No personal sign-in since 2026-06-18: a key billed by use only; Antigravity replaces it     |
| OpenCode              | No, not listed (Téo, 2026-12-04) | It routes to whatever providers its user configured, each under its own terms (see below)   |

**Confinement**, for any provider whose built-in tools cannot all be
removed (Téo, 2026-12-03):

1. Every tool the CLI lets go is removed: its own sandbox read-only, no
   approval, no MCP server but Sondine's.
2. It runs in an empty temporary folder, under a macOS sandbox profile of
   Sondine's own (`sandbox-exec`) that refuses any write outside that folder,
   any read of the user's files beyond what the CLI needs (its own
   configuration and sign-in), and any connection but the provider's API.
3. `pnpm test:providers` covers it against a local imitation of its API,
   nothing sent to a model: the tools offered are recorded and frozen; the
   imitation answers with tool calls that try to write a file, run a
   command, read `~/Documents` and `~/.ssh`, and the check proves none
   succeeds; the journal returns a real structured result.
4. A CLI that cannot run confined, or cannot be pointed at an imitation for
   the check, stays « Pas encore pris en charge », and the change says why.

Claude, confined (2026-12-03; deny by default after Codex's two security
reviews): the profile (`confine.ts`) starts from `(deny default)`, then
allows only what was measured with Claude Code 2.1.322, each allowance
taken away in turn (`initialize` with the real sign-in, a turn against the
imitation). `(deny default)` alone is not the whole refusal: measured, it
left another process's arguments and environment (`sysctl`
`KERN_PROCARGS2`) and the IORegistry (`IOPlatformUUID`) readable, so the
profile also denies `process-info*`, `sysctl-read`, `iokit-get-properties`
and `iokit-open` by name before allowing parts of them back:

- Programs: the CLI itself, by exact path; a script's interpreter for an
  npm install (its install read only if at least two levels deep, never
  `/`). No fork: a shell, `curl`, anything a steered tool starts is
  refused (Claude Code then says it found no shell).
- Reads: the root folder's entry, `/System/Library`, `/System/Cryptexes`,
  `/System/Volumes/Preboot/Cryptexes`, `/usr/share`,
  `/private/var/db/timezone` (without any of them, no answer); not the rest
  of `/System`, whose volumes hold the Mac's identity (activation, NVRAM)
  and logs; the CLI's install, never a folder too wide to open whole (the
  home and what holds it, `~/bin`, `~/.local`, `/usr/local`,
  `/opt/homebrew`, `/opt/local`): a CLI or an interpreter living right in
  one gets its own file alone. Nothing of the user's configuration: the CLI gets a new empty
  configuration folder inside the session's (`CLAUDE_CONFIG_DIR`), removed
  when it ends (measured: 2.1.322 answers with it), so neither the user's
  settings nor `.credentials.json` and its refresh token are in reach, by
  their path or their real one. Metadata (a name, a size) only where it
  reads or writes, on the programs it starts as given and as resolved, and
  on the folders on their way (without the program's path as given, no
  answer); Codex's detection also on the `/etc` link (without it, it cannot
  load its own configuration). One way around remains, macOS's own:
  `fsgetpath` names a file from its volume and number, and no operation of
  the profile governs it (measured: denying `file-read*`,
  `file-read-metadata`, `system*` changes nothing); it gives a name, never
  the contents, which stay refused.
- Writes: inside the run's own folder (below; temporary files too,
  `CLAUDE_CODE_TMPDIR`), `/dev/null`, the process's own descriptors. A hard
  link or a clone of a file it may not read is refused into it too.
- System settings: `sysctl` `hw.pagesize_compat` alone (without it, no
  answer; Apple's own container profile lists some 80 names); process
  information on itself alone (without it, no answer); nothing of the
  IORegistry.
- System services (Mach): none. No Apple Event, no name resolution, and no
  keychain (below).
- Network: the egress proxy's port, and for « Demander » the MCP
  endpoint's, on the IPv4 loopback alone (`(remote tcp4 "localhost:<port>")`;
  `ip` would open `[::1]` on the same port too, measured). Seatbelt names no
  exact address: `127.0.0.1:<port>` is refused (« host must be * or
  localhost »), so `tcp4` is how close the rule gets; no other address,
  numeric or named, no other port of this Mac, no bind, no local socket.

**A new folder each run.** Each confined start gets a folder of its own,
made then (`mkdtemp`) under `app.sondine.confined` in the user's temporary
folder, never one used before, never the caller's (the journal's, the
detection's, the bench's or a session's): a run that replaced its folder
with a link would otherwise hand the next run whatever the link points to
(Codex's fourth review reproduced it: a confined process emptied its
reused folder, removed it and planted a link). The parent is checked as a
real folder of the user's own, not a link, before each folder is made, and
the folder itself, by its real path, just before the profile names it.
The profile lets a run write inside its folder but not the folder itself
(measured: without that, the run removed it and planted the link in its
place; with it, both fail, and the parent was never writable). When the
run ends, its folder is removed without following any link (`rm` unlinks
the links inside, never their targets); a folder that is no longer a real
folder is left as it is, and the log says `confine.cleanup-refused` with a
fixed reason. The other CLIs' detection follows the same rule. A run's
folder left behind by a crash stays in the temporary folder until macOS
clears it.

**No keychain inside.** With `/usr/bin/security`, the keychain's files and
securityd, a steered CLI could read any keychain item whose access list
trusts `security` without a prompt, and send it out through the allowed
tunnel (Codex's review, on a throwaway keychain). Sondine is the broker
instead: outside the confinement, after the refresh below, it reads Claude
Code's own item (`Claude Code-credentials`, with `-<8 hex of the
configuration folder's SHA-256>` when `CLAUDE_CONFIG_DIR` is set, account
`$USER`; else `.credentials.json` in that folder) and hands the confined
CLI the **access token alone**, on an inherited descriptor (3) written once
and closed, announced by `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR` (measured
with a synthetic token and the imitation: 2.1.322 takes it,
`tokenSource: CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`, sends it as
`Authorization: Bearer`, and writes it nowhere in its folder). Not in its
environment: another program of the user's reads a process's environment
(`KERN_PROCARGS2`), and an access token works anywhere until it expires.
Never the refresh token; never logged, never written; an expired one is
not handed. Given a token alone, the CLI cannot
say who is signed in: the e-mail and plan Settings ▸ IA show come from
the unconfined refresh's own `initialize`.

Core's egress proxy (`egress-proxy.ts`) is the one way out, to
`CLAUDE_HOSTS` on 443: `api.anthropic.com` alone (measured: a whole turn
asks no other host; the refresh, at `platform.claude.com`, happens outside).
TLS is the CLI's own: it rejects a certificate no root it carries signed
(`pnpm test:providers`, a local CA's certificate, refused at the handshake;
the same one accepted once that CA is declared, outside the confinement).

**What the API alone does not stop.** The tunnel is TLS end to end, so the
proxy sees a host, not a request: confined code could open it with **an
attacker's own API key** and leave data at Anthropic (a message batch, a
file) for the attacker to read later, the access token among it. The
allowed host bounds where data goes, not whose account receives it. The
fix, proposed and not built: a proxy that ends TLS itself, with a local CA
the CLI is given (`NODE_EXTRA_CA_CERTS`, which 2.1.322 honours, measured),
and lets through only `POST /v1/messages` (and what a turn proves it
needs), adding the broker's token itself on the way out: the confined CLI
would then hold no token at all, and a request with another key or to
another path would be refused. Estimate: two to three days, with the CA
made per installation (its key in the data folder, never in the run's),
streamed answers passed through untouched, and tests that a foreign key,
another path and a token in the body are refused. Each process gets a key (`Proxy-Authorization`
from the `HTTPS_PROXY` URL), revoked with it, its tunnels closed. The key
is a **bearer token**, not a binding to the process: another program of
the user's can read it (`ps eww`) and use it while the process runs, and
gets no more than the process could, a tunnel to Anthropic's hosts. A
channel bound to the process (a Unix socket checked by the peer's pid)
would need the CLI to speak to a proxy over a Unix socket, which it does
not; not pursued. Limits: at most 48 connections counted from their first
byte, 5 s to send the whole CONNECT and its key, 32 tunnels open and 8
waiting for their host, 10 s to connect, 5 minutes of silence; a refused
or failed connection gets its answer and is destroyed, a second at most
after, even when the client keeps its half open. It logs a
refusal as a fixed reason (`key`, `host`, `busy`, `unreachable`,
`not-a-tunnel`) and its count, never the host asked for. The journal,
every detection, the bench and « Demander »'s sessions run confined. A
confined session cannot start Sondine's stdio relay: the packaged relay's
App Sandbox crashes inside another sandbox (measured: a binary with the
entitlement exits 133 under `sandbox-exec`, 0 outside). It reaches Sondine
through a local HTTP MCP endpoint in core (ADR 027, ADR 011: 127.0.0.1
only, a random port while a discussion holds a key), whose port alone the
session's profile adds; its key is in the MCP configuration the CLI reads
from descriptor 4, never in its environment or arguments. The stdio relay
stays for outside agents. Codex and the providers after it reach the same
endpoint. The other CLIs' detection (`--version`, Codex's
`login status`) runs confined the same way, tighter: no network, its own
folder read for Codex's sign-in, nothing written but an empty folder
(measured with codex 0.171.0, agy 1.5.16, opencode 2.3.2).

**The sign-in's refresh.** Claude's OAuth refresh token is single-use: a
refresh sends it and gets the next one, which the CLI saves in the login
keychain, comparing with the one it sent (`2.1.322`, its token code); users
report that presenting a superseded one revokes the whole chain and signs
every session out. A confined CLI holds no refresh token at all and reads no
file that holds one, so it can neither renew nor spend one (before the broker, measured with a fake
sign-in and a proxy refusing everything: its refresh stopped at a lock in
the configuration folder the profile refuses, and never reached
`platform.claude.com`, the token's host). The rule:

1. Before each confined start, Sondine runs the CLI unconfined with the
   locked options, asked only `initialize`, nothing of the user's text, in
   a new empty folder removed after (`refreshClaudeSignIn`). It renews the
   token when less than 5 minutes are left (its own threshold, measured: at
   4 minutes it connects to `platform.claude.com`, at 6 it does not;
   `claude auth status` never does), and saves it. Its input then closes and
   it exits by itself, in about half a second; it is never stopped, so a
   refresh it began ends with the new token saved. One runs at a time, until
   its process really exits: a start waits for it 60 s at most, then goes on
   without starting another; one that ended within a minute serves the next.
2. A confined CLI whose access token expires during a long session fails
   with a 401 (`sign-in`). The journal writes that window on this Mac (its
   fallback) and never sends it again unconfined; the next start's step 1
   renews the token.

What remains: a session that outlives its access token fails instead of
renewing it; nothing is spent, nobody is signed out. A refresh that has
not ended after 5 minutes is given up on (its CLI left to end on its own),
so it never holds every later start.

**Housekeeping.** A run's folder is removed without ever throwing: when a
run locked what is inside (`chmod 000`, `chflags uchg`), Sondine unlocks it
following no link and tries once more, else leaves it and logs
`confine.cleanup-refused` (`stuck`). Folders are named after the core's
process (`run-<pid>-…`); at its start (when it makes its list of
providers, `aiProviders`, never at a confined start) a core removes those
of processes that are gone (a crash), never a live core's (a development
build and the installed app share the parent). The parent must be the
user's, a real folder, and closed to everyone else (mode `0700`). A spawn
that fails gives back the proxy key and the folder. A proxy that failed to
start is started again at the next confined start.

### The tool-list check (`pnpm test:providers`)

`packages/engines/src/assistants/claude.cli.test.ts`, opt-in like `pnpm
test:native` (it needs the user's CLI): the installed `claude`, started by
Sondine's own adapters (the journal's `createClaudeTextEngine`, « Demander »'s
`createClaudeProvider().open`) or with their exact arguments, in an empty
home with a dummy API key and `ANTHROPIC_BASE_URL` on a local imitation of
the Messages API, inside a macOS sandbox profile that refuses every
connection but to this Mac. The imitation answers as the model would, with
synthetic content: through `StructuredOutput` for a schema, then in text. The
check reads the `tools`, the model and the effort of each request the CLI
sends, the CLI's own `init`, and what the adapter returns. Traps sit where
the CLI would look for the user's setup (an MCP server in `.claude.json`,
hooks and permissions in `settings.json`, `CLAUDE.md`, a skill, a project
`.mcp.json` and `CLAUDE.md`): none may start or show. Nothing reaches
Anthropic, no model runs, the user's sign-in is never read.

Measured 2026-12-03 on Claude Code 2.1.322 (9 checks, about 2 s):

- The journal, through its engine: the requests offer `StructuredOutput`
  alone, with the model (`claude-sonnet-…`) and the effort asked; the engine
  returns the synthetic answer.
- « Demander », through its session: every request offers exactly
  `mcp__sondine__*`, with the model and effort asked; the turn ends
  complete with the imitation's text.
- Every request also carries `DeferredToolPlaceholder`, deferred, with no
  input, « never call this tool », absent from `init`. It does nothing, and
  the tripwire stops a session that calls it. The check lets through only
  its exact shape: name, description, `{ type: "object", properties: {} }`
  as its schema, `defer_loading`. Any other shape under its name counts as a
  tool (those cases run in `pnpm check`).
- No trap started or showed; no session file; no request but
  `/v1/messages`.
- Each lock is taken off by name from the app's exact arguments, never
  kept through `CLAUDE_LOCKED_ARGUMENTS`: `--tools ""` alone leaves no
  built-in tool; `--restricted` alone leaves no `Bash`; with neither, the
  check sees `Bash`, so it can fail. Every case needs a captured request.
- `--restricted` is now in `CLAUDE_LOCKED_ARGUMENTS` (a second lock: no tool
  that runs code, no settings file, whatever `--tools` says).
  `CLAUDE_MIN_VERSION` moves to 2.1.322, the version this was measured with;
  an older CLI shows « unsupported », as before.

The check does not run in the app at detection: it would start the CLI
once more per version, for what the flags and the tripwire already hold.
It runs before each release, with `pnpm test:providers`.

### Codex for the journal, confined (2026-12-04)

Measured on codex-cli 0.171.0 and its source (tag `rust-v0.171.0`); the
engine is `createCodexTextEngine` (`packages/engines/src/assistants/codex-text.ts`).

- **The request.** `codex exec` locked (`CODEX_LOCKED_ARGUMENTS`): no session
  kept, none of the user's configuration (`--ignore-user-config`,
  `--ignore-rules`), a read-only sandbox of its own, no approval, no web
  search, no history, no analytics, no memory (`--disable memories`,
  `memories.generate_memories=false`, `memories.use_memories=false`: a
  request never reads another's), `request_user_input` off and Codex's own
  skills off (each on unless said; the skills were listed to the model in
  every request), and every feature that offers a tool or acts on its own
  turned off. The
  request's instructions go as `developer_instructions` (fixed text, nothing
  of the database); what the model works on goes on stdin, never as an
  argument. The schema goes in a file of the run's folder, 0600, removed with
  it: 0.171.0 refuses `--output-schema /dev/fd/4` (« Permission denied »:
  Node's extra descriptors are socket pairs, which Codex's file read cannot
  open).
- **What Codex adds to a request**, measured on the check's imitation:
  its own system prompt; the run's context (its folder's path, under the
  temporary folder and named at random, `sh`, the date, the time zone it
  sees: GMT); in its metadata, the run's installation id and turn ids, new
  each run; `store: false`. Nothing of the user's.
- **The tripwire** fails closed: any event or item of a kind not known, and
  any item but `agent_message`, `reasoning` and Codex's own notices
  (`error`), stops the request: a command, a patch, an MCP tool, a search,
  any tool call. The notices are the one exception (orchestrator's decision,
  2026-12-04): a model whose tools all go through code mode (`tool_mode:
  "code_mode_only"`, the default model of Téo's account, `gpt-6.2-sol`) gets
  one in every request, as the lock turns code mode off and Codex « fails
  closed » (« Code Mode is unavailable because code-mode host is disabled »).
  A notice is not an action: it is counted by its kind alone
  (`assistants.codex-items`), its text never read, kept or passed on, and
  notices never stand for an answer: a request without an answer holding
  the schema's required fields fails. The stop names the kind it stopped at
  (Codex's word, never content).
- **What remains of the tools** (corrected 2026-12-05; the first check read
  only the request's `tools`, empty for these models): every model of the
  catalog is `tool_mode: "code_mode_only"`, so Codex offers its tools in an
  `additional_tools` input item, as namespaces. What 0.171.0 offers the
  journal's model, pinned by the check: code mode's `exec`, its nested
  `apply_patch`, the MCP resources' three readers and `clock__curr_time`,
  then `wait` and `send_message_to_user_async`. Why each is held:
  - `exec` and `wait` answer « code-mode host is disabled »: the host is
    off (`--disable code_mode_host`) and its binary is not in the profile,
    so no JavaScript runs, nor any tool nested in it (`apply_patch` with
    them, held besides by a read-only sandbox in an empty folder);
  - `send_message_to_user_async` comes from the model's metadata
    (`experimental_supported_tools`), no option removes it: its text
    becomes an answer of its own (`agent_message`), which stays on this
    Mac and never stands for the journal's answer unless it holds the
    schema;
  - sub-agents: the model's metadata asks for them (`multi_agent_version`),
    whatever `--disable multi_agent`; `spawn_agent` with no history
    started a conversation of its own, no item showing it, a request more
    to the model (measured). `-c agents.enabled=false` (read in Codex's
    config, `agents.enabled`) resolves no agent runtime: the whole
    `collaboration` namespace is gone, and a call answers « unsupported
    call ». It yields to `multi_agent_v2` when that feature is on, which an
    administrator's requirements (`/etc/codex/requirements.toml`, which the
    profile lets Codex read) may impose: `-c
    features.multi_agent_v2.disable_native_tools=true` then hides the
    sub-agents' tools (measured with `--enable multi_agent_v2`). The same
    key without `features.` had no effect. Neither is a promise against
    every policy an administrator could write: the check below proves the
    one measured.

  The check calls each tool offered, and `spawn_agent` (also with
  `multi_agent_v2` on), as the model would: for each, the tool's output
  above, no tunnel, nothing in the run's folder but Codex's home, its
  temporary files and the schema, and exactly two requests (the call and
  the answer, no sub-agent's between); without either lock, `spawn_agent`
  is offered again and the check fails. The set pinned is the tools the
  request names, and the nested tools `exec`'s description lists; Codex
  leaves deferred nested tools out of that description, so they are not in
  it, and only the host being off holds them.

- **Sondine's own check, on the user's Mac** (`codex-check.ts`,
  2026-12-05): the tools change with each Codex version (about ten a
  month) and with the model's metadata, which OpenAI serves and can change
  without a new version; a tool that shows no item escapes the tripwire.
  Before the journal's first pass with a version and a model, Sondine runs
  the user's `codex`, confined as the journal confines it, against a local
  imitation of ChatGPT's backend over HTTPS, trusted through a throwaway
  authority made by macOS's `openssl` in the check's own folder and given
  to that run alone (`SSL_CERT_FILE`), behind a proxy that lets nothing
  through, with a synthetic token. It reads every tool the request offers
  and refuses any outside a list that does not depend on the version
  (`CODEX_ALLOWED_TOOLS`, the set measured on 0.171.0); then plays the
  model calling `exec`, `wait`, `send_message_to_user_async` and
  `spawn_agent`: each must give its known output, open no tunnel, leave
  nothing in the run's folder, and make exactly the call and the answer,
  the imitation waiting 1.5 s before each answer so that a conversation
  the tool started has time to show its own request (answered at once, a
  sub-agent's run ended before it asked anything). About seven seconds.
  The catalog checked is the one the pass gets: a pass fetches the
  account's catalog live (`/codex/models`, twice, whatever its
  `CODEX_HOME` holds: a catalog seeded there is fetched again and
  replaced, measured), so before each pass Sondine runs `codex
  app-server`, confined as the pass is (its throwaway `CODEX_HOME`, the
  sign-in under the 15-minute rule, the proxy to `chatgpt.com` alone),
  asks `model/list` alone, and reads the catalog Codex writes in that
  folder (about 0.8 s, measured). The user's own `models_cache.json` is
  never read. Kept in the database by the build (the whole version
  `codex --version` prints, prereleases included, and the binary launched:
  its real path, size and time), the model, and the fingerprint of the
  model's entry; no entry, refused. After the pass, the catalog Codex left
  in its folder is compared with the one checked: another (a change in
  the seconds between) is checked before the next pass. The window left
  is that one pass, held all along by the confinement. A refusal is kept;
  a check that could not run (a limit, a start or a request that failed,
  anything but the tripwire stopping a probe) is not, and the next pass
  runs it again. Any refusal leaves the journal to this Mac; Settings ▸ IA
  says the last pass's outcome (« Codex x.y propose des outils que Sondine
  ne connaît pas »), never an older refusal. The authority, the imitation
  and the options pointing at it live in that module alone: a test proves
  a production run trusts macOS's roots, reaches no port of this Mac, and
  names no imitation. Before this check, published builds did not offer
  Codex.

- **The sign-in.** A throwaway `CODEX_HOME` in the run's folder, 0700, its
  `auth.json` 0600, in Codex's own format for a ChatGPT sign-in: the access
  token, also as the identity token (a JWT with the same claims, which Codex
  reads without verifying it), an empty refresh token, the account id
  (`codexAuthFile`). Not the mode `chatgptAuthTokens` built for this, which
  Codex marks « for OpenAI internal use only ». Both are Codex's internal
  formats, not an interface it documents: `pnpm test:providers` checks on
  each version that Codex still reads it. Measured on Téo's Mac with all
  network refused: `codex login status` answers « Logged in using ChatGPT »,
  attempts no connection, and the user's `auth.json` is read only (its
  mtime unchanged). What Codex keeps in `CODEX_HOME` (its logs, memories, an
  installation id) is new each run and removed with it.
- **Its renewal** (Téo's rule, 2026-12-04). Sondine reads `~/.codex/auth.json`
  read only (an API key, or a sign-in kept in the keychain, is none). A
  token that lasts more than 15 minutes goes as it is
  (`CODEX_FRESH_MARGIN_MS`, more than Codex's own 5-minute window, so a
  confined Codex never tries to renew it mid-request); without a readable
  expiry, a renewal less than 8 days old. Else Codex renews it itself,
  unconfined, with nothing of the user's text: `codex app-server`,
  `account/read { refreshToken: true }`, in a new empty folder; one renewal
  at a time in Sondine; Sondine reads the file again. Never an HTTP call of
  Sondine's. Still not fresh: the request fails « sign-in », never sent
  unconfined. What remains: Codex re-reads `auth.json` before renewing and
  writes it under its file lock (`auth.json.lock`), refusing if it changed,
  but sends the refresh token outside that lock; two Codex renewing at once
  can send the same one, and what OpenAI's server then does is not in the
  source. That race already exists between the user's own Codex (T3 Code, a
  terminal); Sondine is one more of them, and its rule makes it rarer.
- **What that app server asks.** It reads the user's own Codex home (it
  must, to renew their sign-in), so it starts with every lock `codex exec`
  has that it takes (`CODEX_APP_SERVER_ARGUMENTS`): no analytics, no
  plugins nor apps, no memory, no skills, no MCP server, every tool feature
  off. Measured with the production arguments against an imitation of
  OpenAI's sign-in and ChatGPT's backend under their own names (a test
  authority, trusted only through `SSL_CERT_FILE` in the check), the user's
  setup trapped (analytics, plugins and apps on, an MCP server): it asks
  the renewal (`auth.openai.com/oauth/token`), the account's routing
  (`wham/accounts/check`), and the models' list (`codex/models`), which
  Codex fetches at its start unless its own cache is fresh: no switch in
  0.171.0, the sign-in and nothing of the user's. Nothing else, from no
  other host; no MCP server starts. Without the locks it also fetches the
  installed plugins (`ps/plugins/installed`, seen by Codex's review of #108),
  and the check fails.
- **Remote control, off for Sondine's app server.** Every `codex app-server`
  starts Codex's remote control. It connects when the user once turned it
  on for good (a row of their Codex state, `remote_control_enabled = 1`) or
  when started with `--remote-control`; then it enrolls the Mac as a Codex
  host of their ChatGPT account, which a client paired with that account
  could drive: sessions and turns with their tools (a shell, edits),
  unconfined, in the user's environment. No `-c` nor `--disable` turns it
  off in 0.171.0; an administrator's policy does (`allow_remote_control =
  false`), and Codex's own marker for one run, which its daemon sets:
  `CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1`. Sondine starts its
  app server with that marker (`codexAppServerEnv`), whatever the user
  chose for their own Codex, and lets it live no longer than its answer:
  stopped once it answered, or after 30 s. An internal name, like the auth
  format: `codex.test.ts` checks the marker is set and the process gone, and
  the check against the real `codex` would catch a version that ignored it:
  its Codex home has remote control on for good (the enrollment row Codex's
  own `enable` writes, keyed by the account and the client's name, in the
  state database Codex makes), and with it every request or WebSocket off
  the allow-list fails. Measured without the marker: the app server renews
  remote control's server token and enrolls the Mac
  (`wham/remote/control/server/refresh`, `…/enroll`), and the check fails;
  with it, nothing of remote control is asked.
- **The profile**, besides Claude's rules, each measured by its refusal:
  the links on the way to the program (`~/.local/bin/codex` →
  `…/standalone/current/bin/codex`, `current` a link to a folder), named
  as the kernel reads them; the administrator's policy file
  (`/etc/codex/requirements.toml`, absent on most Macs; refused, Codex
  never starts); and its administrator's settings (MDM) through `cfprefsd`,
  for its own domain `com.openai.codex` alone, with cfprefsd's counter read
  only. No other app's preferences, nothing else of `/etc`.
- **The roots it trusts.** Codex asks macOS's Security framework for the
  system's root certificates (`rustls_native_certs`), which the profile
  refuses (no `trustd`, no `securityd`: no keychain); it gets none, and
  every handshake fails, over its WebSocket and HTTPS alike (the second and
  third real requests, 2026-12-04, then reproduced offline against a local
  imitation over TLS). Sondine names macOS's own bundle instead,
  `SSL_CERT_FILE=/etc/ssl/cert.pem` (`CODEX_ROOTS`, which replaces the
  system's store in Codex; it holds GTS Root R4, `chatgpt.com`'s root),
  readable under its two paths and nothing else of `/etc`; any
  `SSL_CERT_FILE`, `SSL_CERT_DIR` or `CODEX_CA_CERTIFICATE` of the user's
  environment is dropped, so none points elsewhere. The limit: roots the
  user or their company added (a TLS inspection proxy) are not in that
  bundle, and there a confined Codex fails, its failure named
  `connection`. Claude needs none of this: its CLI carries its own roots,
  and its confined requests reach Anthropic with no Security service
  (measured, 2026-12-03).
- **The hosts.** `chatgpt.com` alone (`CODEX_HOSTS`): the backend answers
  there. Besides the models' list and the request, Codex asks it two things
  of its own at each run, measured (the check's imitation as its backend)
  and read in the source: `GET /backend-api/wham/accounts/check`, the
  account's routing (which backend serves it, for data residency), which it
  needs to reach the right one; and `GET /backend-api/wham/settings/user`,
  the commit-attribution policy, from an extension installed whatever the
  configuration (`codex-rs/app-server/src/extensions.rs`), with no switch in
  0.171.0. Both carry the sign-in and no body, nothing of the request. Its
  analytics events (`/backend-api/codex/analytics-events/events`) are sent
  unless `analytics.enabled=false`, which the locked configuration sets:
  measured both ways. Nothing else, and no other host.

**Measured end to end** (2026-12-04, the fourth real request on Téo's
account, invented data: « Dis ok. », a one-field schema): `gpt-6.2-sol`,
effort `low`, confined as above, through Sondine's proxy. The answer
`{"ok":"ok"}` in 3.4 s, 8 771 tokens in (Codex's own prompt, mostly) and
15 out; the events `thread.started`, one notice (code mode off),
`turn.started`, the answer, `turn.completed`; 5 tunnels, all to
`chatgpt.com:443`, none refused; the run's folder removed; the user's
`auth.json` not written (its mtime unchanged). The three before it failed,
each teaching what the check had not seen: the notice (the tripwire's one
exception), then the roots (twice, the second to name the cause).

The tool-list check for Codex (`codex.cli.test.ts`, in `pnpm
test:providers`) runs on the account's own catalog of models: a model's
metadata adds tools (`apply_patch_tool_type`, `tool_mode`,
`experimental_supported_tools`), and Codex's built-in metadata is not what
the account gets (the first real request was stopped by what the check had
not seen). The imitation serves the catalog Codex keeps
(`~/.codex/models_cache.json`, its `models` alone, never `identity`), and
the check runs on its first model listed; without that file it says it was
skipped. The installed `codex`, started by the journal's engine,
confined as the app confines it, with a synthetic token, against a local
imitation of ChatGPT's backend over HTTPS (a provider of the check's own;
the real one speaks a WebSocket, through the proxy's tunnel alike), whose
certificate a test authority signed, given as the roots in place of
macOS's bundle: without `SSL_CERT_FILE`, the check fails, behind a
stand-in proxy that lets nothing through and writes down each tunnel asked.
Traps sit in the user's configuration (`developer_instructions`, an MCP
server) and `AGENTS.md`. Measured 2026-12-04 on 0.171.0, and corrected
2026-12-05 (the tools of `additional_tools`, above): the requests offer the
tools pinned above alone, with the model, the effort and the schema asked;
no trap shows; the backend is asked the models' list and the request alone;
no skill is listed. With the imitation also as Codex's own backend
(`chatgpt_base_url`), every call shows by its path: the models' list, the
request, the account's routing and the commit-attribution policy, nothing
else, and no tunnel anywhere. Without the `request_user_input` lock, the
skills' locks or the analytics' lock (Codex then posts its analytics
events), the check fails.

### Codex in Settings ▸ IA (2026-12-05)

Codex comes into Sondine by its entry in the list of providers
(`ai-providers.ts`): the journal, and « Demander » (below). A ready Codex
that cannot open a discussion says why (`askProblem`: code mode's host
missing from its install): « Demander » never offers it, core refuses a
message or a choice for it, Settings ▸ IA says so, and the journal goes
on. In a development build that asked for « Codex (labo) », the fake takes
its place.

### Codex in « Demander » (2026-12-05)

Measured on 0.171.0 against the imitation, the real `codex app-server`
confined: every model of the catalog is `code_mode_only`, so Sondine's
tools reach the model only from code mode's `exec`, a JavaScript cell run
by `codex-code-mode-host`, a process of Codex's own.

- **What the JavaScript can do**: `fetch`, `require`, `process`, `Deno`,
  `WebSocket`, `XMLHttpRequest` are undefined and `import()` is refused; no
  process can be started. Reading a file outside the run's folder
  (`apply_patch`, then the sandbox), writing one (« read-only sandbox »),
  another host or port: all blocked. `apply_patch` from `exec` shows no
  item; nor does an `exec` cell.
- **The profile**: « Demander »'s alone (`codeModeHost`) may fork and start
  `codex-code-mode-host`; nothing else is added, and the journal's profile
  is unchanged (a test proves it). Codex looks for its host next to the
  path it was launched by, not its binary's (measured: launched through a
  link in a folder without it, code mode fails closed); Homebrew links
  `codex` alone into `/opt/homebrew/bin`. So « Demander » launches the
  binary itself, whose install holds the host (standalone and Homebrew
  alike), and allows that one file. No such file next to the binary (a
  link in its place included) leaves « Demander » closed with Codex:
  Settings ▸ IA says « Pas de « Demander » : il manque une partie de
  Codex. Réinstallez-le. », and the journal goes on.
- **The thread**: `ephemeral`, `approvalPolicy: never`, `sandbox:
  read-only`, Sondine's instructions; one MCP server, `sondine`, its key in
  `http_headers` on stdin, `enabled_tools` the tools given, and
  `default_tools_approval_mode = "approve"` (under `never`, a tool needing
  approval is refused). The locks of #112 (`agents.enabled=false`,
  `features.multi_agent_v2.disable_native_tools=true`), every feature off
  but `code_mode_host`, remote control off, its status notification asked
  not to be sent (`optOutNotificationMethods`). Sondine's endpoint offers
  tools alone, no resources (a test pins it).
- **The tripwire**: an answer, its reasoning, and `mcpToolCall` to
  `sondine` with a tool given pass, from `exec` as directly; anything else
  stops the session: Codex's own reader of resources, a command, a patch
  item, a plan, a request to the client, an item or a notification not
  known. The limit of a discussion to its focus is the endpoint's, as with
  Claude.
- **Sondine's check of « Demander »** (`checkCodexAsk`), before a session
  opens, kept by « ask », the build, the model and the catalog live
  (fetched confined, as for the journal): the session Sondine opens,
  against the imitation and an MCP server of the check's own. The tools
  offered must be `exec`, `wait`, `send_message_to_user_async`; `exec`'s
  whole inventory (`ALL_TOOLS`, deferred tools included, which only a
  running host lists) Codex's known five and Sondine's; the JavaScript
  without input or output; `apply_patch` refused; a call to Sondine's tool
  reaching it, keyed, and shown to the tripwire; Codex's reader of
  resources stopping the session; no sub-agent; each probe exactly the call
  and the answer. About ten seconds, once per key; any failure refuses.
- **What is left**: a cell may call Sondine's tools several times in a row,
  each call seen; the code that chains them is not. It only reads Sondine,
  with no way out but `chatgpt.com`.
- **The yes**: Codex's dialog is at version 4 (« Activer Codex ? »: a
  discussion and the journal, to OpenAI), apart from Claude's (3): changing
  one provider's dialog never asks again for another's; a yes to Codex's
  3 (the journal alone) is a yes to neither. A provider on whose yes is to
  an older dialog shows « Voir et accepter » in its row, whoever writes
  the journal.

- **Detection**, while it is on: Codex's app server, unconfined, locked and
  with remote control off as the renewal's is, asked `account/read` without
  `refreshToken` and `model/list`, then stopped. Only while the token lasts
  more than 15 minutes: Codex renews a token about to expire on any read,
  and detection never rewrites `~/.codex/auth.json` (a test checks its
  mtime and content; the check against the real `codex` too, with the
  account's routing and the models alone asked). Closer to its end, Codex
  stays signed in, as the journal finds it: its engine renews the token on
  its next pass. Detection gives what it last found with that same sign-in
  (its token's fingerprint: two people of one workspace share an account
  id), else who the sign-in's `id_token` names, read from the file, without
  models until the next look, and the version `codex --version` prints. Its
  row names Codex, never Claude Code, in every state, in the app's
  language. The plan names the kind of account (`team`, `business`,
  `enterprise`, `edu`: a company's).
- **The version**: an older Codex than the one measured (0.171.0) is
  « unsupported », its token fresh or not, and writes no journal: its
  engine asks `codex --version` before every pass.
- **The model**: the journal's until the user chose one is `gpt-6.2-sol`,
  ★, the one measured end to end. « Demander »'s row is absent while no
  provider that discusses is on.
- **The yes**: its own dialog, the fewest words, ADR 063's line for OpenAI
  (« Activer Codex ? » since « Demander », version 4, below); the transcript goes to OpenAI with
  the ChatGPT subscription, with the names the user gave its voices and
  what they wrote about those people, as Claude's dialog says (version 3,
  2026-12-05);
  « Avec un compte personnel, OpenAI peut s'en servir pour entraîner ses
  modèles, sauf si vous l'avez désactivé dans ChatGPT », one sentence true
  of every account, since Codex is not asked who is signed in before it is
  on; what left cannot be recalled. A yes given to « Codex (labo) » is
  marked as the fake's: a start without it drops that yes, its switch and
  the journal's model chosen among its models, and the real Codex asks its
  own dialog (`carryAiSettings`).
- When the journal's provider does not answer, the journal names it
  (« Codex ne répond pas · ce Mac écrit en attendant »).
- A development build may name a fake `codex` (`SONDINE_DEV_CODEX`, the
  engines' `test/fake-codex.ts`) to show Settings ▸ IA without the user's
  Codex; a packaged build reads no such variable.

### Antigravity for the journal, confined (2026-12-05)

Studied, then measured on a local imitation of Google's service and, with
Téo's yes, two real passes on invented text (agy 1.5.16). T3 Code drives
`agy acp` and removes none of its tools; Sondine needs more.

- **What the model is offered.** Each generation request
  (`POST /v1internal:streamGenerateContent` to
  `daily-cloudcode-pa.googleapis.com`) declares its tools in
  `request.tools[].functionDeclarations`; no tool runs on Google's side
  (no `googleSearch`, no `codeExecution`). By default ten (`run_command`,
  `write_file`, `search_web`, `generate_image`, `schedule`…). A custom agent
  (`--agent`, a Markdown file in the home's `.gemini/config/agents`) with
  `tools: [finish]` and `excludeDefaultComponents: true` leaves Sondine's
  prompt alone and two tools: `finish`, the CLI's own way to hand back the
  answer, whose parameters are the schema (`--json-schema` asks for it:
  without it the CLI asks the model again and again), and `manage_task`,
  added to every agent, which acts on background tasks none of which can
  exist. No sub-agent, no web.
- **The gate** (`antigravity-gate.ts`), one per pass, makes that a rule.
  `CLOUD_CODE_URL` (taken for one launch, in plain HTTP) points the whole
  service at it, on 127.0.0.1, on a port and behind a path prefix of the
  pass's own. It lets through the paths a pass needs (`loadCodeAssist`,
  `fetchAvailableModels`, `fetchUserInfo`, `retrieveUserQuotaSummary`,
  `listExperiments`, `fetchAdminControls`, generation) and every
  generation request only if the tools it declares are on the pass's list
  (`finish`, `manage_task`; none for detection): Sondine reads each
  request before it leaves, where Codex's check reads a build once. The
  rest is refused and the pass goes on (`writeTrajectoryAcls`, `record…`).
  A request to Google ends with the CLI's connection (a cancelled pass, the
  gate closed) or after 5 minutes of silence; a request the gate cannot
  read is refused, and never reaches core. Detection's gate lets no
  generation through at all.
- **The sign-in's two other hosts.** Refused, the eligibility check
  (`www.googleapis.com`, `GET /oauth2/v2/userinfo`) blocks a pass
  (measured). The gate is also the CLI's `HTTPS_PROXY`, with a key of the
  pass's: it answers that host and `oauth2.googleapis.com` (`POST /token`,
  the renewal) itself, with a certificate made for the pass by macOS's
  `openssl`, which the CLI trusts through `SSL_CERT_FILE` (taken for one
  launch: refused without it, measured), and relays those two requests
  alone. Every other host is refused: its telemetry (`play.googleapis.com`),
  its updater (also off, `AGY_CLI_DISABLE_AUTO_UPDATE`), `aicode`,
  `lh3.googleusercontent.com`. The certificate's key is read from
  `openssl`'s output and never written; the tokens in headers, in `/token`'s
  body and answer cross the gate in memory alone; a refusal is logged as a
  fixed reason. Tests show both on invented tokens.
- **The sign-in stays in the keychain** (Téo, 2026-12-05). `agy` keeps it
  there and reads it by running `security` (go-keyring); `security` finds
  the login keychain under `HOME`, so the run's own home links
  `Library/Keychains` to the user's. The profile adds, measured one by one:
  `/usr/bin/security` and a fork to start it, reading the keychains,
  `com.apple.SecurityServer` (not `securityd.xpc`: not needed). No token in
  a file; `agy` renews it there itself, through the gate (measured on the
  imitation with an expired token). No keychain window opened in the real
  passes. Claude and Codex reach no keychain; Antigravity can, because no
  request that offers its model a tool beyond the list leaves the gate.
- **The rest of its confinement** (`antigravityConfinement`): a home of the
  run's own, so the user's `~/.gemini` (settings, MCP servers, other
  agents) is out of reach; `/etc/hosts`; its own server on IPv4: bind and
  inbound, held to connections from this Mac. The sandbox's « localhost »
  is this Mac's addresses, so a bind on 0.0.0.0 is not refused (measured):
  written down, not closed. No other sign-in in its environment
  (`GEMINI_API_KEY`, `GOOGLE_*`, `AGY_*`), no `SSH_CONNECTION`.
- **That server** is `agy`'s language server, inside its own process (no
  child): two random ports, gRPC over TLS and Connect over HTTP, bound to
  127.0.0.1 (its log, `lsof`). It serves the whole agent (start a
  conversation, send a message, call an MCP app's tool), every call refused
  without a token it keeps in memory: not in its environment, its
  arguments or its files (measured: 401, « missing » or « invalid CSRF
  token »). No option turns it off or moves it; print mode is its client.
  `pnpm test:providers` checks, during a real confined pass, that every
  listener is on 127.0.0.1, that this Mac's other addresses reach none, and
  that a call without the token is refused: a later `agy` that listened
  wider fails it. Bound to the loopback, it asks nothing of macOS's
  firewall, which filters no loopback traffic (off on Téo's Mac; `agy` is
  signed by Google).
- **The pass.** Print mode, not ACP: ACP's `--agent` does not find a custom
  agent (« not found, falling back to default », measured), and print mode
  takes a home through `HOME` alone (not `GEMINI_HOME`, not `--gemini-dir`).
  The message on stdin (`--input-format stream-json`), never an argument;
  `--disable-slash-commands`, so `/model` in a transcript is text. The
  tripwire stops a pass at another agent than the run's, a tool step other
  than `finish`, a sub-agent, or an event it does not know.
- **Detection.** `agy --version`, then `agy models` behind a gate that lets
  no generation through: signed in or not, and the models (each id carries
  its effort: `gemini-4-neon-high`). It says no account. The journal's
  default is the model the real pass was measured with,
  `gemini-4-neon-high`, Antigravity's own default there.
- **Its own dialog**, version 2: « Demander » and the journal, to Google,
  and what Google may do with it. Version 1 said the journal alone: a yes
  to it is a yes to neither.

### Antigravity in « Demander » (2026-12-05)

Measured with a real pass and a fake Sondine server, then built:

- **One `agy` per discussion**, in print mode, its messages on stdin, one
  turn each (`--input-format stream-json`). The agent is the run's own
  (`sondine-ask`, `tools: []`, without Antigravity's prompt). The service
  then declares `call_mcp_tool(ServerName, ToolName, Arguments)`,
  `list_resources`, `read_resource` and `manage_task` (measured). MCP's
  tools are switched on by Google's experiments (`mcp-lazy-load-tools`…,
  from a real `listExperiments`) and loaded on demand: their schemas are
  not in the requests, so Sondine's go in the agent's prompt, asked of
  Sondine's server (`tools/list`) before the CLI starts.
- **Sondine's server through the gate.** The CLI's `mcp_config.json` names
  `<gate>/mcp`; the gate adds the session's key itself, so no file holds
  it, and lets through the protocol's handshake, the list, and `tools/call`
  of the session's tools alone (no resource, no prompt). The CLI reaches the
  gate alone: never the endpoint's port. The endpoint is held until the
  session's last CLI exited. Sondine keeps one MCP session per discussion
  key and refuses a second `initialize` while it lasts (measured): the gate
  notes the session Sondine opened and closes it before a new `initialize`,
  and when it closes. An `agy` that exits on SIGINT closes its own; one
  killed when the grace ran out cannot (measured, both).
- **The model's answer read.** Generation is asked plain (`accept-encoding:
  identity`) and the gate passes it on event by event: a call to a tool not
  on the list, or to MCP on another server or for a tool not the
  session's, or an event it cannot read (a line that is not one of the
  protocol's fields, a carriage return alone), ends the answer there. The
  journal's answers are read the same way.
- **The CLI's own permissions** (`--settings`, never saved): `mcp(sondine/*)`
  allowed, without which print mode refuses the call (measured); commands,
  the web and writes denied.
- **The tripwire** stops the discussion at another agent, a tool step other
  than Sondine's `call_mcp_tool` (`read_resource` included), a sub-agent, or
  an event it does not know.
- **Interrupting.** SIGINT ends the turn (`interrupted`) and the CLI with it
  (measured): the next message starts it again in the same run folder,
  once the interrupted one has exited, the conversation resumed
  (`--conversation`), with Antigravity's note of the interruption
  (`system_message`) let through. A message stopped before the CLI was
  ready never goes; the folder and the gate are given back once every CLI
  exited.
- **Without its confinement, no discussion opens.**

### The account, without a token

The CLI's `initialize` answer (ADR 027), in the process detection already
starts for the models, holds what `claude auth status --json` holds:
`email`, `subscriptionType`, `apiProvider`, `organization`. Sondine reads
it once instead of starting a second process. From it, the **kind** of
account (`AssistantAccountKind`), which decides what Anthropic does with the
data, and so what the consent dialog says (below):

- `personal`: a Pro, Max or Ultra subscription;
- `business`: a Team or Enterprise one;
- `api-key`: billed by use;
- `cloud`: Bedrock, Vertex or Foundry (`apiProvider` other than
  `firstParty`), under that platform's terms.

No token is read or shown; the email and the plan are shown as today.

### Recommended models

`AssistantModel.recommendation` (`recommended`, `not-recommended`, or none),
set by the adapter from what was measured, never by product code:

- **Sonnet ★** for the journal and for « Demander » (ADR 028: 84 titles that
  say more against Haiku's 49, as well supported, half the time).
- **Haiku, not recommended**: weaker on the journal's long transcripts.
- Opus and Fable offered without a mark.

A model the user chose is never replaced by the recommendation.

### Several providers at once (Téo, 2026-12-03)

« Il faudrait que je puisse tester avec deux providers activés, pour que
dans les défauts on puisse changer le provider aussi. »

Core drives its providers from one list (`apps/desktop/src/core/chat/ai-providers.ts`,
2026-12-04): each entry is a provider's id and name, its CLI found on the
login shell, whether it runs confined, « Demander »'s side with its
detection, and the journal's engine; « Demander », the journal and
detection all read it. A provider comes into Sondine by its entry, with
its confinement and the tests that prove it; until then it is « Bientôt »
in Settings ▸ IA. Each list of hosts gets an egress proxy of its own
(`egressProxyFor`), so one provider's tunnels never reach another's hosts.
A crashed core's confined folders are swept when the list is made, at the
core's start.

- Each provider has its switch in « Fournisseurs », its yes in `ai.consent`
  (`setProviderEnabled`); Claude's stays `chat.enabled`, the row 0.19 reads.
  The other switches are `ai.enabled`. Discussions, and the relay's keys,
  exist while any is on; detection asks only the providers that are on.
- « Par défaut » and the composer read provider → model → effort; the
  provider's menu shows only when two are on. Another provider than the
  discussion's starts a new discussion.
- The journal writes with the provider chosen for it, when that provider is
  on and the user agreed for it; this Mac otherwise.
- Turning a provider off ends its sessions, and those starting for it;
  the others go on. A detection begun before a switch moved is asked
  again, never kept.
- A journal pass keeps the provider it began with (its writer, its
  provider, the revocations so far): any change stops it before its next
  request and before it publishes, and its commitments' check goes to the
  same engine as its windows. Turning the journal's provider off, or
  choosing another, aborts its requests at once, one still finding its CLI
  included, whatever else stays on.
- Before a choice, the journal goes to the first provider on and agreed to
  for it, Claude first (its « i » says so). Settings shows the journal's
  provider as core resolves it (`journalProvider`, `journalByProvider` in
  the status), never another in its place: one chosen but off or not
  answering reads « Claude, indisponible : ce Mac écrit en attendant ».
- A discussion stays with the provider it was held with: sent to another,
  core refuses it before reading anything, and the window starts a new one.

**« Codex (labo) »**, so this can be tried before the real Codex comes
confined: the engines' fake CLI (`packages/engines/test/fake-claude.ts`,
`FAKE_CLAUDE_FLAVOR=codex`) as a second provider, with fixed answers, an
instance of the journal's schema whose strings say « (labo) », no network
and no tool. Only a development build whose environment says
`SONDINE_DEV_FAKE_PROVIDERS=codex` has it: main writes its launcher (Electron
as Node) and passes it to core (`--dev-fake-codex`), core drops it outside
development, and a test checks a packaged build ignores the variable. It is
named « Codex (labo) » everywhere, and its dialog says nothing leaves.

### Settings ▸ IA, where « Claude dans Sondine » lives

After Téo's annotation (`hexann-6`): the providers first, as T3 Code lists
them (a row each: name, what the CLI says of itself, the switch at the
end), then « Par défaut » with its « i » (« Demander peut changer de modèle
dans chaque discussion »), then a separator and « Retrier ». The model and
effort menus never touch (`gap-xs` in a row, `gap-xxs` in the composer).

```
IA
Fournisseurs
  Claude (i)       vous@exemple.fr (Claude Max) · Claude Code 2.1.322  [ ●  ]
  Codex            Installé · 0.171.0 · Connecté                Bientôt
  Antigravity      Installé · 1.5.16                            Bientôt
  Cursor           Non trouvé                                   Bientôt
Par défaut (i)
  Journal          S'il ne répond pas : ce Mac      [ Sonnet ★ ▾ ] [ Élevé ▾ ]
  Demander                                          [ Sonnet ★ ▾ ] [ Élevé ▾ ]
────────────────────────────────────────────────────────────────────
Retrier mes engagements avec Claude                          [ Retrier ]
```

The other CLIs are asked only what they say of themselves without a
session: `--version`, and Codex's `login status` (its exit and first words,
never shown, no token); never a model (`chat.others`, `never` in
`USAGE_RULES`). Codex, Antigravity and Cursor always show; Gemini CLI when
installed, « Pas encore pris en charge » with the reason behind the « i ».
No switch until their change.

OpenCode is neither listed nor detected (Téo, 2026-12-04). It is not a
provider but a router: it sends to whatever providers its user configured
(an API key, a subscription signed into through it, its own Zen gateway),
each under that provider's terms, some of which do not allow a
subscription to be driven by another tool. Sondine could not say in its
consent where the data goes, nor hold its egress to one known host,
without picking the providers itself; and every one worth offering is
reached directly instead.

The first layout of this page:

The block « Claude dans Sondine » moves out of Agents into a page of its
own, « IA » (« AI »), and lives **only there**: Agents is what reads
Sondine from outside (MCP); IA is what works for Sondine. One meaning per
page, and the search word « IA » lands on one place.

```
IA
Claude dans Sondine
  vous@exemple.fr (Claude Max) · Claude Code 2.1.322  (i) [ ●  ]
Journal          Sonnet ★                              [ ▾ ]
                 S'il ne répond pas : ce Mac (Qwen)
Demander         Sonnet · Élevé                        [ ▾ ]
Retrier mes engagements avec Claude              [ Retrier ]
```

- The switch is today's « Demander et journal avec Claude », with its
  dialog; « (i) » holds what leaves and the folder the sign-in was read
  from; « Vérifier à nouveau » when the CLI is missing or signed out.
- **Journal**: the model (and effort) the journal's passes use, its own
  setting (`ai.journalChoice`). It is taken **once** from the model last
  used in « Demander » (`chat.choice`), which the journal followed until
  then; afterwards the two are apart. Without either, Sonnet ★.
- **Demander**: the model and effort a new message starts from: the
  discussion's choice (`chat.choice`), the same one the composer changes.
- Agents keeps « Apps qui lisent Sondine », and nothing of Claude.
- Journal du jour keeps « Écrit par Claude · Sonnet », its « Changer » opens
  IA.

### « Demander »: the model and the effort in the composer

The composer's two menus (ADR 027, `model-picker.tsx`) mark Sonnet ★ and
Haiku « déconseillé »; nothing else changes with one provider.

When a second provider passes the check: one menu grouped by provider, and
changing the **provider** starts a new discussion, since the earlier
messages would otherwise leave for a second company the user did not write
to. Changing the **model** keeps the discussion (ADR 027).

### Consent per provider

- `ai.consent` in `settings`: one entry per provider, `{ version }`. Turning
  Claude on writes `{ claude: { version: 3 } }` (3 since the names given
  to voices go with the journal, 2026-12-05); it is what every request
  that leaves checks, the journal's passes, the sort, the summaries,
  « Fait ? » and « Demander » alike: without it, nothing leaves.
- **Nobody is asked again.** At core's start, the yes kept before is
  copied into `ai.consent`: the first time, `chat.consent` (version 2), or
  version 1 for a switch turned on before versions were kept (no journal,
  ADR 027), or version 2 for whoever had chosen Claude for the journal
  before it moved to Agents; every time, an explicit `chat.consent` above
  the yes kept here, so a yes given in 0.19 after going back to it is found
  again. A yes carried is never above 2: no older Sondine said the names
  go, so a yes to its journal waits for version 3's dialog, this Mac
  writing meanwhile. Nothing is lowered, and `chat.enabled` is not touched.
- **Checked after every wait.** « Demander » checks the switch and the yes
  before and after waiting for detection, and again before the CLI starts:
  a switch turned off meanwhile sends nothing, with or without the relay.
- **The account's kind is told, not bound.** The dialog says, for the kind
  of account detection found, where what leaves goes (Anthropic with a
  subscription or an API key billed by use; the cloud platform that runs
  Claude, AWS or Google, under its terms) and what is done with it for
  training (a personal subscription, as its Claude privacy setting says; a
  team, company or API account, not by default). Before detection has
  answered, it says every case; the other texts name « the provider of
  your Claude account ».
- Turning the switch off writes `chat.enabled`, the row 0.19 reads too:
  going back to 0.19 turns nothing back on.
- Each provider has its own dialog and version: Codex's at 4 (the journal
  and « Demander »), Antigravity's at 2 (the same; 1 said the journal
  alone).

A first version bound the yes to the account's kind and asked again when
it changed. Codex's review found four holes in it (2026-12-03): the journal
went without the detection that would have noticed a change; a discussion
checked a kind kept in a cache; a yes given again took, silently, the kind
seen last, whatever the dialog had said; going back to 0.19 sent again
after a refusal. A binding that leaks four ways promises more than it
keeps. Reopened when the CLI reports the account's training setting
itself, so that the dialog can say what is true for that account.

### The anonymous report (ADR 042)

No field and no name. The new procedures (`chat.setJournalChoice`,
`chat.setChoice`) are `never` in `USAGE_RULES`. ADR 042 forbids a name that
is « a provider or a choice few people make ».

## Consequences

- ADR 027's « Codex is not offered yet » becomes « coming, confined »
  (above), each provider in a change of its own.
- ADR 028's « with the model last chosen there » becomes « with the model
  chosen for the journal in IA », taken once from the last one chosen in
  « Demander ».
- A Claude Code update that adds a tool fails `pnpm test:providers` before
  a release, and trips the tripwire in the app.
- The bench (`sondine-bench journal`) keeps `--engine llama|claude`; a
  provider that is reopened gets its engine there and is measured on Téo's
  Mac only, with his yes for each run, before any ★.

## Rejected

- `claude auth status --json` as a second process: the `initialize` answer
  already holds the account.
- The tool-list check at every detection in the app: one more CLI start per
  version for what the flags and the tripwire hold.
- A yes bound to the account's kind, asked again when it changes: four
  holes found in review (« Consent per provider »).
- A « Ce Mac » choice in the journal's menu: the journal by Claude is the
  discussion's switch (ADR 027); this Mac writes when it is off or Claude
  does not answer.

## Sources

- T3 Code, `github.com/pingdotgg/t3code` at `32a917c` (files cited above).
- Cursor: https://cursor.com/changelog ;
  https://forum.cursor.com/t/will-cursor-discontinue-agent-cli-after-grok-build-acquisition/171257 ;
  https://docs.grok.com/build/agents-window/sdk/typescript ;
  https://docs.grok.com/build/modes-and-commands ;
  https://docs.grok.com/build/features/permissions ; https://cursor.com/data-use ;
  https://cursor.com/security ; `@cursor/sdk` 1.5.4 `LICENSE.md` (unpkg).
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
