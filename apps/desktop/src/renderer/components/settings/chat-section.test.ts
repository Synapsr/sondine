import type { ChatProvider, ChatStatus } from "@sondine/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// Settings ▸ IA (ADR 063): Claude's switch and account, the journal's model
// and the one « Demander » starts from, Sonnet ★ until the user chose; and
// what the dialog says of the data for the kind of account. Invented state.

const model = (
  id: string,
  name: string,
  recommendation: "recommended" | "not-recommended" | null,
) => ({
  id,
  name,
  description: null,
  efforts: ["low", "high"],
  defaultEffort: "high",
  isDefault: false,
  recommendation,
});

const provider: ChatProvider = {
  id: "claude",
  name: "Claude",
  state: "ready",
  executable: "/A/claude",
  version: "2.1.322",
  home: null,
  account: { email: "vous@exemple.fr", plan: "Claude Max", kind: "personal" },
  models: [
    model("opus", "Opus", null),
    model("sonnet", "Sonnet", "recommended"),
    model("haiku", "Haiku", "not-recommended"),
  ],
  problem: null,
  refused: false,
  askProblem: null,
};

const core = vi.hoisted(() => ({
  status: null as ChatStatus | null,
}));

vi.mock("../../core/orpc", () => ({
  errorMessage: String,
  orpc: {
    chat: {
      key: () => ["chat"],
      watch: { key: () => ["chat", "watch"] },
      status: {
        key: () => ["chat", "status"],
        queryKey: () => ["chat", "status"],
        call: vi.fn(),
        queryOptions: () => ({
          queryKey: ["chat", "status"],
          queryFn: () => Promise.resolve(core.status),
        }),
      },
      others: {
        queryOptions: () => ({
          queryKey: ["chat", "others"],
          queryFn: () =>
            Promise.resolve({
              providers: [
                { id: "codex", installed: true, version: "0.171.0", signedIn: true },
                { id: "antigravity", installed: true, version: "1.5.16", signedIn: null },
                { id: "cursor", installed: false, version: null, signedIn: null },
                { id: "gemini", installed: true, version: "0.40.0", signedIn: null },
              ],
            }),
        }),
      },
      setEnabled: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
      setChoice: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
      setJournalChoice: {
        mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }),
      },
    },
  },
}));

const dom = parseHTML("<!doctype html><html><body></body></html>");
vi.stubGlobal("window", dom.window);
vi.stubGlobal("document", dom.document);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
for (const name of [
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
] as const) {
  vi.stubGlobal(name, dom[name]);
}
const { createRoot } = await import("react-dom/client");
const { m } = await import("../../paraglide/messages.js");
const {
  ChatSection,
  antigravityConsentPoints,
  antigravityLine,
  codexConsentPoints,
  leavesPoint,
  otherStatusLine,
  problemLine,
  trainingPoint,
} = await import("./chat-section");

let root: Root;
const text = () => dom.document.body.textContent ?? "";

async function render(status: ChatStatus) {
  core.status = status;
  const container = dom.document.createElement("div");
  dom.document.body.replaceChildren(container);
  root = createRoot(container);
  const client = new QueryClient();
  act(() =>
    root.render(createElement(QueryClientProvider, { client }, createElement(ChatSection))),
  );
  await vi.waitFor(() => expect(text()).toContain("vous@exemple.fr"));
}

const on: ChatStatus = {
  enabled: true,
  available: [
    {
      id: "claude",
      name: "Claude",
      enabled: true,
      lab: false,
      journalAccepted: true,
    },
  ],
  providers: [provider],
  choice: { provider: "claude", model: "opus", effort: "low" },
  canRead: true,
  journalAccepted: true,
  journalChoice: null,
  journalProvider: "claude",
  journalByProvider: true,
};

afterEach(() => act(() => root.unmount()));

describe("Settings ▸ IA", () => {
  it("lists the providers as T3 Code does: Claude with its switch, the others with their state, none to turn on", async () => {
    await render(on);
    expect(text()).toContain(m.ai_providers_title());
    await vi.waitFor(() => expect(text()).toContain("Codex"));
    expect(text()).toContain(`${m.ai_other_installed()} · 0.171.0 · ${m.ai_other_signed_in()}`);
    expect(text()).toContain("Antigravity");
    expect(text()).toContain("Cursor");
    expect(text()).toContain(m.ai_other_missing());
    expect(text()).toContain(m.ai_soon());
    expect(text()).toContain(m.ai_not_supported());
    // One switch only: Claude's.
    expect(dom.document.querySelectorAll('[role="switch"]').length).toBe(1);
  });

  it("proposes Sonnet ★ for the journal until the user chose, under « Par défaut », and keeps « Demander »'s choice", async () => {
    await render(on);
    expect(text()).toContain(m.ai_defaults_title());
    expect(text()).toContain(m.ai_journal_model());
    expect(text()).toContain(m.ai_journal_fallback());
    expect(text()).toContain("Sonnet ★");
    expect(text()).toContain(m.ai_ask_model());
    expect(text()).toContain("Opus");
  });

  it("shows no journal's model before the user agreed the journal goes, only the way to agree", async () => {
    await render({
      ...on,
      journalAccepted: false,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: true,
          lab: false,
          journalAccepted: false,
        },
      ],
    });
    expect(text()).toContain(m.chat_journal_accept());
    expect(text()).not.toContain(m.ai_journal_fallback());
    expect(text()).toContain(m.ai_ask_model());
  });

  it("tells what Anthropic does with the data for the kind of account (ADR 063)", () => {
    const withKind = (kind: "personal" | "business" | "api-key" | "cloud") => ({
      ...provider,
      account: { ...provider.account!, kind },
    });
    // Before detection answered: every case.
    expect(trainingPoint(null)).toBe(m.chat_point_training_all());
    expect(trainingPoint({ ...provider, state: "signed-out" })).toBe(m.chat_point_training_all());
    expect(trainingPoint(withKind("personal"))).toBe(m.chat_point_training_personal());
    expect(trainingPoint(withKind("business"))).toBe(m.chat_point_training_business());
    expect(trainingPoint(withKind("api-key"))).toBe(m.chat_point_training_business());
    expect(trainingPoint(withKind("cloud"))).toBe(m.chat_point_training_cloud());
  });

  it("says where it leaves for the kind of account: Anthropic, or the cloud platform (ADR 063)", () => {
    const withKind = (kind: "personal" | "business" | "api-key" | "cloud") => ({
      ...provider,
      account: { ...provider.account!, kind },
    });
    expect(leavesPoint(null)).toBe(m.chat_point_leaves_unknown());
    expect(leavesPoint({ ...provider, state: "signed-out" })).toBe(m.chat_point_leaves_unknown());
    expect(leavesPoint(withKind("personal"))).toBe(m.chat_point_leaves());
    expect(leavesPoint(withKind("business"))).toBe(m.chat_point_leaves());
    expect(leavesPoint(withKind("api-key"))).toBe(m.chat_point_leaves_api_key());
    expect(leavesPoint(withKind("cloud"))).toBe(m.chat_point_leaves_cloud());
  });

  it("with « Codex (labo) » on: two switches, a provider menu in the defaults, Codex no longer « Bientôt » (ADR 063)", async () => {
    const codex: ChatProvider = {
      ...provider,
      id: "codex",
      name: "Codex (labo)",
      account: { email: "labo@exemple.fr", plan: "ChatGPT (labo)", kind: "personal" },
      models: [model("gpt-5.5", "GPT-5.5 (labo)", null)],
    };
    await render({
      ...on,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: true,
          lab: false,
          journalAccepted: true,
        },
        {
          id: "codex",
          name: "Codex (labo)",
          enabled: true,
          lab: true,
          journalAccepted: true,
        },
      ],
      providers: [provider, codex],
    });
    await vi.waitFor(() => expect(text()).toContain("Antigravity"));
    expect(dom.document.querySelectorAll('[role="switch"]').length).toBe(2);
    expect(text()).toContain("Codex (labo)");
    expect(text()).toContain("labo@exemple.fr");
    // The provider's own menu, before the model's.
    expect(
      dom.document.querySelector(
        `[aria-label="${m.chat_provider_trigger({ provider: "Claude" })}"]`,
      ),
    ).not.toBeNull();
    // Codex's « Bientôt » row gives way to its own.
    expect(text().split(m.ai_soon()).length - 1).toBe(2);
  });

  it("offers the journal to Codex when it alone was agreed to, Claude never asked (ADR 063)", async () => {
    const codex: ChatProvider = {
      ...provider,
      id: "codex",
      name: "Codex (labo)",
      models: [model("gpt-5.5", "GPT-5.5 (labo)", null)],
    };
    await render({
      ...on,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: false,
          lab: false,
          journalAccepted: false,
        },
        {
          id: "codex",
          name: "Codex (labo)",
          enabled: true,
          lab: true,
          journalAccepted: true,
        },
      ],
      providers: [codex],
      // The page reads each provider's own yes, not this one (for Claude, never asked).
      journalAccepted: false,
      journalChoice: null,
      // As core resolves it: Codex, the first on and agreed to.
      journalProvider: "codex",
      journalByProvider: true,
      choice: null,
    });
    expect(text()).toContain(m.ai_journal_fallback());
    expect(text()).toContain("GPT-5.5 (labo)");
  });

  it("with Codex on: its model for the journal and « Demander »'s; without code mode's host, the journal's alone, and why (ADR 063)", async () => {
    const codex: ChatProvider = {
      ...provider,
      id: "codex",
      name: "Codex",
      account: { email: "vous@exemple.fr", plan: "plus", kind: "personal" },
      models: [model("gpt-6.2-sol", "GPT-6.2-Sol", "recommended")],
    };
    const state: ChatStatus = {
      ...on,
      enabled: false,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: false,
          lab: false,
          journalAccepted: false,
        },
        {
          id: "codex",
          name: "Codex",
          enabled: true,
          lab: false,
          journalAccepted: true,
        },
      ],
      providers: [codex],
      journalAccepted: false,
      journalChoice: null,
      journalProvider: "codex",
      journalByProvider: true,
      choice: null,
    };
    await render(state);
    expect(text()).toContain("GPT-6.2-Sol");
    // Claude off: « Désactivé », as every provider off says.
    expect(text().split(m.ai_provider_off()).length - 1).toBe(1);
    // Its own CLI named, not Claude Code's.
    expect(text()).toContain(
      m.ai_codex_account({ account: "vous@exemple.fr (plus)", version: "2.1.322" }),
    );
    expect(text()).toContain(m.ai_journal_model());
    expect(text()).toContain(m.ai_ask_model());
    expect(text()).not.toContain(m.ai_codex_no_ask());
    expect(text()).not.toContain(m.chat_journal_accept());
    // On, its yes to an older dialog (the journal alone): the row asks again, Claude's journal or not.
    act(() => root.unmount());
    await render({
      ...state,
      available: state.available.map((one) =>
        one.id === "codex" ? { ...one, journalAccepted: false } : one,
      ),
    });
    expect(text()).toContain(m.chat_journal_accept());
    // No code mode's host in its install: no « Demander », and the row says why.
    act(() => root.unmount());
    await render({ ...state, providers: [{ ...codex, askProblem: "No host." }] });
    const defaults = text().slice(text().indexOf(m.ai_defaults_title()));
    expect(defaults).toContain(m.ai_journal_model());
    expect(defaults).not.toContain(m.ai_ask_model());
    expect(text()).toContain(m.ai_codex_no_ask());
    const refused = m.ai_codex_refused({ version: "2.1.322" });
    expect(text()).not.toContain(refused);
    // Sondine's check refused this version's tools: the row says so (ADR 063).
    act(() => root.unmount());
    await render({ ...state, providers: [{ ...codex, refused: true }] });
    expect(text()).toContain(refused);
  });

  it("names Codex, never Claude Code, in its row's problems", () => {
    const codex: ChatProvider = {
      ...provider,
      id: "codex",
      name: "Codex",
      account: { email: "vous@exemple.fr", plan: "plus", kind: "personal" },
    };
    expect(problemLine({ ...codex, state: "missing" })).toBe(m.ai_codex_missing());
    expect(problemLine({ ...codex, state: "signed-out" })).toBe(m.ai_codex_signed_out());
    expect(problemLine({ ...codex, state: "unsupported" })).toBe(m.ai_codex_unsupported());
    expect(problemLine({ ...codex, state: "failed" })).toBe(m.ai_codex_failed());
    expect(problemLine({ ...provider, state: "failed" })).toBe(m.chat_provider_failed());
  });

  it("tells what OpenAI does with the journal in one sentence true of every account: Codex is not asked before (ADR 063)", () => {
    expect(codexConsentPoints()).toEqual([
      m.ai_codex_point_ask(),
      m.ai_codex_point_journal(),
      m.ai_codex_point_training(),
      m.chat_point_limits(),
      m.chat_point_back(),
    ]);
  });

  it("names Antigravity in its row: its version when ready, its own words for what keeps it (ADR 063)", () => {
    const antigravity: ChatProvider = {
      ...provider,
      id: "antigravity",
      name: "Antigravity",
      version: "1.5.16",
      account: null,
      askProblem: null,
    };
    expect(antigravityLine(antigravity)).toBe(m.ai_antigravity_ready({ version: "1.5.16" }));
    expect(antigravityLine({ ...antigravity, state: "failed" })).toBeNull();
    expect(antigravityLine(provider)).toBeNull();
    expect(problemLine({ ...antigravity, state: "missing" })).toBe(m.ai_antigravity_missing());
    expect(problemLine({ ...antigravity, state: "signed-out" })).toBe(
      m.ai_antigravity_signed_out(),
    );
    expect(problemLine({ ...antigravity, state: "unsupported" })).toBe(
      m.ai_antigravity_unsupported(),
    );
    expect(problemLine({ ...antigravity, state: "failed" })).toBe(m.ai_antigravity_failed());
  });

  it("tells what goes to Google, from a discussion and the journal, and what Google may do with it (ADR 063)", () => {
    expect(antigravityConsentPoints()).toEqual([
      m.ai_antigravity_point_ask(),
      m.ai_antigravity_point_journal(),
      m.ai_antigravity_point_training(),
      m.chat_point_limits(),
      m.chat_point_back(),
    ]);
  });

  const labCodex = (): ChatProvider => ({
    ...provider,
    id: "codex",
    name: "Codex (labo)",
    models: [model("gpt-5.5", "GPT-5.5 (labo)", null)],
  });
  const providerTrigger = (name: string) =>
    dom.document.querySelector(`[aria-label="${m.chat_provider_trigger({ provider: name })}"]`);

  it("shows the journal on Claude as core keeps it, Claude off and Codex on: never Codex in its place (ADR 063)", async () => {
    await render({
      ...on,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: false,
          lab: false,
          journalAccepted: true,
        },
        {
          id: "codex",
          name: "Codex (labo)",
          enabled: true,
          lab: true,
          journalAccepted: true,
        },
      ],
      providers: [labCodex()],
      journalChoice: { provider: "claude", model: "sonnet", effort: null },
      journalProvider: "claude",
      journalByProvider: false,
    });
    expect(text()).toContain(m.ai_journal_unavailable({ provider: "Claude" }));
    expect(text()).not.toContain(m.ai_journal_fallback());
    expect(providerTrigger("Claude")).not.toBeNull();
  });

  it("shows Claude for the journal when core takes it, on but not answering, Codex ready (ADR 063)", async () => {
    await render({
      ...on,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: true,
          lab: false,
          journalAccepted: true,
        },
        {
          id: "codex",
          name: "Codex (labo)",
          enabled: true,
          lab: true,
          journalAccepted: true,
        },
      ],
      providers: [{ ...provider, state: "signed-out" }, labCodex()],
      journalChoice: null,
      journalProvider: "claude",
      journalByProvider: true,
    });
    expect(text()).toContain(m.ai_journal_unavailable({ provider: "Claude" }));
    expect(providerTrigger("Claude")).not.toBeNull();
  });

  it("says what another CLI says of itself, in a few words", () => {
    const codex = { id: "codex" as const, installed: true, version: "0.171.0", signedIn: false };
    expect(otherStatusLine(codex)).toBe(
      `${m.ai_other_installed()} · 0.171.0 · ${m.ai_other_signed_out()}`,
    );
    expect(otherStatusLine({ ...codex, version: null, signedIn: null })).toBe(
      m.ai_other_installed(),
    );
    expect(otherStatusLine({ ...codex, installed: false })).toBe(m.ai_other_missing());
  });
});
