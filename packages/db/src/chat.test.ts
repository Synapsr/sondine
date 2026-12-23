import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  discussionAccepted,
  providerConsent,
  setProviderEnabled,
  codexCheck,
  codexLast,
  setCodexCheck,
  setCodexLast,
  addChatMessage,
  chatChoice,
  chatDiscussion,
  chatDiscussionsReading,
  carryAiSettings,
  claudeConsent,
  journalChoice,
  setJournalChoice,
  chatJournalAccepted,
  claudeDictationAccepted,
  chatEnabled,
  chatMessages,
  chatReadCount,
  chatReadEpisode,
  createChatDiscussion,
  deleteChatDiscussion,
  finishChatMessage,
  listChatDiscussions,
  recordChatReads,
  setChatChoice,
  setChatDiscussionChoice,
  setChatDiscussionLimited,
  setChatEnabled,
  settleInterruptedChatMessages,
  staleChatDiscussions,
} from "./chat";
import { bumpInputGeneration } from "./publish";
import {
  count,
  seedEpisode,
  seedTrackRun,
  t0,
  tempDatabase,
  type TempDatabase,
} from "./test-helpers";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const discussion = (title = "Quand rappeler ?") =>
  createChatDiscussion(temp.db, {
    title,
    provider: "claude",
    model: "opus",
    effort: "high",
    nowMs: t0,
  });

const person = (name: string) =>
  Number(
    temp.db.client
      .prepare("INSERT INTO people (name, created_at_ms, updated_at_ms) VALUES (?, 0, 0)")
      .run(name).lastInsertRowid,
  );

const item = (trackRunId: number) =>
  Number(
    temp.db.client
      .prepare(
        `INSERT INTO context_items (kind, track_run_id, anchor_sample, body, origin, created_at_ms, updated_at_ms)
         VALUES ('note', ?, 0, 'devis à 1 200 €', 'app', 0, 0)`,
      )
      .run(trackRunId).lastInsertRowid,
  );

describe("chat settings", () => {
  it("is off until the user turns it on", () => {
    expect(chatEnabled(temp.db)).toBe(false);
    setChatEnabled(temp.db, true, t0);
    expect(chatEnabled(temp.db)).toBe(true);
    setChatEnabled(temp.db, false, t0 + 1);
    expect(chatEnabled(temp.db)).toBe(false);
  });

  const setting = (key: string, value: string) =>
    temp.db.client
      .prepare("INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, 1)")
      .run(key, value);
  const row = (key: string) =>
    (
      temp.db.client.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
        | { value: string }
        | undefined
    )?.value;

  it("lets nothing leave without a yes in ai.consent (ADR 063)", () => {
    // The switch on, yet no yes anywhere: no journal by Claude.
    setting("chat.enabled", "true");
    expect(claudeConsent(temp.db)).toBe(0);
    expect(chatJournalAccepted(temp.db)).toBe(false);
    // A yes kept only in the old key counts once carried, not before.
    setting("chat.consent", "2");
    expect(chatJournalAccepted(temp.db)).toBe(false);
    carryAiSettings(temp.db, t0);
    expect(claudeConsent(temp.db)).toBe(2);
    // A yes to version 2 did not say the names go: the journal waits for version 3's.
    expect(chatJournalAccepted(temp.db)).toBe(false);
    setChatEnabled(temp.db, true, t0 + 1);
    expect(claudeConsent(temp.db)).toBe(4);
    expect(chatJournalAccepted(temp.db)).toBe(true);
  });

  it("lets a dictation go to Claude only on the dialog that names dictations (ADR 064)", () => {
    // A yes to version 3: the journal goes on, no dictation does.
    setting("chat.enabled", "true");
    setting("ai.consent", JSON.stringify({ claude: { version: 3 } }));
    expect(chatJournalAccepted(temp.db)).toBe(true);
    expect(claudeDictationAccepted(temp.db)).toBe(false);
    setChatEnabled(temp.db, true, t0);
    expect(claudeDictationAccepted(temp.db)).toBe(true);
    // Claude turned off: the yes stays, nothing leaves.
    setChatEnabled(temp.db, false, t0 + 1);
    expect(claudeDictationAccepted(temp.db)).toBe(false);
  });

  it("counts a yes given before the journal was in it as a yes to the discussion alone", () => {
    // Turned on before the version was kept: the dialog said nothing leaves without a message.
    setting("chat.enabled", "true");
    carryAiSettings(temp.db, t0);
    expect(claudeConsent(temp.db)).toBe(1);
    expect(chatJournalAccepted(temp.db)).toBe(false);
    // Turned on again, after the dialog that says what the journal sends.
    setChatEnabled(temp.db, true, t0);
    expect(claudeConsent(temp.db)).toBe(4);
    expect(chatJournalAccepted(temp.db)).toBe(true);
    setChatEnabled(temp.db, false, t0 + 1);
    expect(claudeConsent(temp.db)).toBe(4);
  });

  it("keeps the yes of whoever had chosen Claude for the journal before it moved to Agents, as version 2", () => {
    setting("chat.enabled", "true");
    setting("journal.settings", '{"enabled":true,"writer":"claude"}');
    carryAiSettings(temp.db, t0);
    expect(claudeConsent(temp.db)).toBe(2);
    expect(chatJournalAccepted(temp.db)).toBe(false);
  });

  it("carries nothing for whoever never said yes, and never lowers a yes", () => {
    carryAiSettings(temp.db, t0);
    expect(claudeConsent(temp.db)).toBe(0);
    expect(row("ai.consent")).toBeUndefined();
    setChatEnabled(temp.db, true, t0 + 1);
    // A lower old key (an older Sondine run meanwhile) changes nothing here.
    setting("chat.consent", "1");
    carryAiSettings(temp.db, t0 + 2);
    expect(claudeConsent(temp.db)).toBe(4);
  });

  it("finds again a yes given in 0.19 after going back to it, without turning anything on", () => {
    // Here first: a switch turned on before versions were kept, carried as version 1.
    setting("chat.enabled", "true");
    carryAiSettings(temp.db, t0);
    expect(claudeConsent(temp.db)).toBe(1);
    expect(chatJournalAccepted(temp.db)).toBe(false);
    // Back in 0.19, the user agrees to the journal; 0.19 writes its own key.
    temp.db.client.prepare("DELETE FROM settings WHERE key = 'chat.enabled'").run();
    setting("chat.enabled", "false");
    setting("chat.consent", "2");
    // Here again: the yes is found, the switch stays as 0.19 left it.
    carryAiSettings(temp.db, t0 + 1);
    expect(claudeConsent(temp.db)).toBe(2);
    // 0.19's yes did not say the names go: found, not taken for more.
    expect(chatJournalAccepted(temp.db)).toBe(false);
    expect(chatEnabled(temp.db)).toBe(false);
  });

  it("writes the row an older Sondine reads: turned off here stays off there", () => {
    setChatEnabled(temp.db, true, t0);
    setChatEnabled(temp.db, false, t0 + 1);
    expect(row("chat.enabled")).toBe("false");
    expect(chatEnabled(temp.db)).toBe(false);
  });

  it("takes the journal's model once from « Demander »'s, then keeps them apart", () => {
    setChatChoice(temp.db, { provider: "claude", model: "opus", effort: "high" }, t0);
    carryAiSettings(temp.db, t0);
    expect(journalChoice(temp.db)).toEqual({ provider: "claude", model: "opus", effort: "high" });
    // A later choice in « Demander » no longer reaches the journal.
    setChatChoice(temp.db, { provider: "claude", model: "haiku", effort: null }, t0 + 1);
    carryAiSettings(temp.db, t0 + 2);
    expect(journalChoice(temp.db)?.model).toBe("opus");
    setJournalChoice(temp.db, { provider: "claude", model: "sonnet", effort: "medium" }, t0 + 3);
    expect(journalChoice(temp.db)?.model).toBe("sonnet");
    expect(chatChoice(temp.db)?.model).toBe("haiku");
  });

  it("leaves the journal on the recommended model when « Demander » had none, even once one is chosen", () => {
    carryAiSettings(temp.db, t0);
    expect(journalChoice(temp.db)).toBeNull();
    setChatChoice(temp.db, { provider: "claude", model: "opus", effort: "high" }, t0 + 1);
    carryAiSettings(temp.db, t0 + 2);
    expect(journalChoice(temp.db)).toBeNull();
  });

  it("keeps Sondine's checks of Codex's tools by build, model and metadata, and the last pass's outcome (ADR 063)", () => {
    expect(codexCheck(temp.db, "0.171.0|gpt|aaa")).toBeNull();
    setCodexCheck(temp.db, "0.171.0|gpt|aaa", true, t0);
    setCodexCheck(temp.db, "0.172.0|gpt|bbb", false, t0 + 1);
    expect(codexCheck(temp.db, "0.171.0|gpt|aaa")).toBe("ok");
    expect(codexCheck(temp.db, "0.172.0|gpt|bbb")).toBe("refused");
    // Another model's metadata: not checked yet.
    expect(codexCheck(temp.db, "0.171.0|gpt|ccc")).toBeNull();
    // What Settings says is the last pass's: a refusal then a pass checked and held reads held.
    expect(codexLast(temp.db)).toBeNull();
    setCodexLast(temp.db, "0.172.0", false, t0 + 2);
    expect(codexLast(temp.db)).toEqual({ version: "0.172.0", ok: false });
    setCodexLast(temp.db, "0.172.0", true, t0 + 3);
    expect(codexLast(temp.db)).toEqual({ version: "0.172.0", ok: true });
  });

  it("asks each provider's own dialog: Codex's at 4, which also says the discussion, Claude's untouched (ADR 063)", () => {
    // A yes to Codex's dialog of the journal alone (3): neither the journal nor a discussion.
    setting("ai.consent", JSON.stringify({ claude: { version: 1 }, codex: { version: 3 } }));
    expect(chatJournalAccepted(temp.db, "codex")).toBe(false);
    expect(discussionAccepted(temp.db, "codex")).toBe(false);
    // Claude's first yes said the discussion already; not the journal.
    expect(discussionAccepted(temp.db, "claude")).toBe(true);
    expect(chatJournalAccepted(temp.db, "claude")).toBe(false);
    // Codex turned on after its dialog: 4, both; Claude's yes as it was.
    setProviderEnabled(temp.db, "codex", true, t0);
    expect(providerConsent(temp.db, "codex")).toBe(4);
    expect(chatJournalAccepted(temp.db, "codex")).toBe(true);
    expect(discussionAccepted(temp.db, "codex")).toBe(true);
    expect(claudeConsent(temp.db)).toBe(1);
  });

  it("asks Antigravity's own dialog at 2, which also says the discussion: a yes to 1 is a yes to neither (ADR 063)", () => {
    setting("ai.consent", JSON.stringify({ antigravity: { version: 1 } }));
    expect(chatJournalAccepted(temp.db, "antigravity")).toBe(false);
    expect(discussionAccepted(temp.db, "antigravity")).toBe(false);
    setProviderEnabled(temp.db, "antigravity", true, t0);
    expect(providerConsent(temp.db, "antigravity")).toBe(2);
    expect(chatJournalAccepted(temp.db, "antigravity")).toBe(true);
    expect(discussionAccepted(temp.db, "antigravity")).toBe(true);
    // The others' yeses untouched.
    expect(providerConsent(temp.db, "codex")).toBe(0);
    expect(claudeConsent(temp.db)).toBe(0);
  });

  it("keeps the last choice of provider, model and effort", () => {
    expect(chatChoice(temp.db)).toBeNull();
    setChatChoice(temp.db, { provider: "claude", model: "opus", effort: "high" }, t0);
    expect(chatChoice(temp.db)).toEqual({ provider: "claude", model: "opus", effort: "high" });
    setChatChoice(temp.db, { provider: "claude", model: "haiku", effort: null }, t0 + 1);
    expect(chatChoice(temp.db)).toEqual({ provider: "claude", model: "haiku", effort: null });
  });
});

describe("chat discussions", () => {
  it("keeps the focus a discussion started on and its limit (ADR 037)", () => {
    const id = createChatDiscussion(temp.db, {
      title: "Résume",
      provider: "claude",
      model: "opus",
      effort: null,
      nowMs: t0,
      focus: { kind: "episode", episodeId: 7 },
      limited: true,
    });
    expect(chatDiscussion(temp.db, id)).toMatchObject({
      focus: { kind: "episode", episodeId: 7 },
      limited: true,
    });
    expect(setChatDiscussionLimited(temp.db, id, false)).toBe(true);
    expect(chatDiscussion(temp.db, id)?.limited).toBe(false);
    // An older discussion reads everything.
    expect(chatDiscussion(temp.db, discussion())).toMatchObject({ focus: null, limited: false });
    expect(setChatDiscussionLimited(temp.db, 999, true)).toBe(false);
  });

  it("keeps a discussion's messages in order, newest discussion first", () => {
    const first = discussion("Premier");
    const second = discussion("Second");
    addChatMessage(temp.db, {
      discussionId: first,
      role: "user",
      text: "Un",
      atMs: t0 + 10,
      streaming: false,
    });
    const answer = addChatMessage(temp.db, {
      discussionId: first,
      role: "agent",
      text: "",
      atMs: t0 + 10,
      streaming: true,
    });
    finishChatMessage(temp.db, answer, {
      text: "Jeudi.",
      tools: [{ id: "t1", tool: "search_transcripts" }],
      stopped: false,
      failure: null,
    });
    expect(listChatDiscussions(temp.db).map((d) => d.id)).toEqual([first, second]);
    expect(chatMessages(temp.db, first)).toEqual([
      expect.objectContaining({ role: "user", text: "Un", streaming: false }),
      {
        id: answer,
        role: "agent",
        text: "Jeudi.",
        atMs: t0 + 10,
        tools: [{ id: "t1", tool: "search_transcripts" }],
        streaming: false,
        stopped: false,
        failure: null,
      },
    ]);
    setChatDiscussionChoice(
      temp.db,
      first,
      { provider: "claude", model: "haiku", effort: null },
      t0 + 20,
    );
    expect(chatDiscussion(temp.db, first)).toMatchObject({
      model: "haiku",
      effort: null,
      updatedAtMs: t0 + 20,
    });
  });

  it("marks answers a stopped core left streaming as stopped", () => {
    const id = discussion();
    const answer = addChatMessage(temp.db, {
      discussionId: id,
      role: "agent",
      text: "",
      atMs: t0,
      streaming: true,
    });
    expect(settleInterruptedChatMessages(temp.db)).toBe(1);
    expect(chatMessages(temp.db, id)).toEqual([
      expect.objectContaining({ id: answer, streaming: false, stopped: true }),
    ]);
  });

  it("deletes a discussion with its messages and reads", () => {
    const id = discussion();
    const { episodeId } = seedEpisode(temp.db);
    addChatMessage(temp.db, {
      discussionId: id,
      role: "user",
      text: "Un",
      atMs: t0,
      streaming: false,
    });
    recordChatReads(temp.db, id, { episodes: [episodeId], people: [], items: [] });
    expect(deleteChatDiscussion(temp.db, id)).toBe(true);
    expect(count(temp.db, "chat_messages")).toBe(0);
    expect(count(temp.db, "chat_reads")).toBe(0);
    expect(deleteChatDiscussion(temp.db, id)).toBe(false);
  });

  it("finds the discussions that read something since deleted or changed, and only them", () => {
    const trackRunId = seedTrackRun(temp.db);
    const kept = seedEpisode(temp.db, [[10, 20]], trackRunId).episodeId;
    const passage = seedEpisode(temp.db, [[30, 40]], trackRunId).episodeId;
    const gone = seedEpisode(temp.db, [[50, 60]], trackRunId).episodeId;
    const marie = person("Marie");
    const note = item(trackRunId);

    const readsKept = discussion("Garde");
    const readsPassage = discussion("Passage");
    const readsGone = discussion("Supprimé");
    const readsMarie = discussion("Marie");
    const readsNote = discussion("Note");
    const readsNothing = discussion("Rien");
    recordChatReads(temp.db, readsKept, { episodes: [kept], people: [], items: [] });
    recordChatReads(temp.db, readsPassage, { episodes: [kept, passage], people: [], items: [] });
    recordChatReads(temp.db, readsGone, { episodes: [gone, 999], people: [], items: [] });
    recordChatReads(temp.db, readsMarie, { episodes: [], people: [marie], items: [] });
    recordChatReads(temp.db, readsNote, { episodes: [], people: [], items: [note] });
    // Ids that do not exist are not recorded (nothing of them was read).
    expect(chatReadCount(temp.db, readsGone)).toBe(1);
    expect(staleChatDiscussions(temp.db)).toEqual([]);

    bumpInputGeneration(temp.db, passage, t0 + 1);
    temp.db.client.prepare("DELETE FROM episodes WHERE id = ?").run(gone);
    temp.db.client.prepare("DELETE FROM people WHERE id = ?").run(marie);
    temp.db.client.prepare("DELETE FROM context_items WHERE id = ?").run(note);
    expect(staleChatDiscussions(temp.db)).toEqual([readsPassage, readsGone, readsMarie, readsNote]);
    expect(staleChatDiscussions(temp.db)).not.toContain(readsKept);
    expect(staleChatDiscussions(temp.db)).not.toContain(readsNothing);

    // Reading the changed episode again does not make the earlier answers fresh.
    recordChatReads(temp.db, readsPassage, { episodes: [passage], people: [], items: [] });
    expect(staleChatDiscussions(temp.db)).toContain(readsPassage);
    expect(chatDiscussionsReading(temp.db, [kept, 999])).toEqual([readsKept, readsPassage]);
  });
  it("says whether a discussion read an episode as it still is, for an excerpt", () => {
    const trackRunId = seedTrackRun(temp.db);
    const read = seedEpisode(temp.db, [[10, 20]], trackRunId).episodeId;
    const other = seedEpisode(temp.db, [[30, 40]], trackRunId).episodeId;
    const gone = seedEpisode(temp.db, [[50, 60]], trackRunId).episodeId;
    const id = discussion();
    const elsewhere = discussion("Autre");
    recordChatReads(temp.db, id, { episodes: [read, gone], people: [], items: [] });
    recordChatReads(temp.db, elsewhere, { episodes: [other], people: [], items: [] });
    expect(chatReadEpisode(temp.db, id, read)).toBe("read");
    // Read by another discussion only: not this one's to show.
    expect(chatReadEpisode(temp.db, id, other)).toBe("not-read");
    expect(chatReadEpisode(temp.db, id, 999)).toBe("not-read");
    bumpInputGeneration(temp.db, read, t0 + 1);
    expect(chatReadEpisode(temp.db, id, read)).toBe("changed");
    temp.db.client.prepare("DELETE FROM episodes WHERE id = ?").run(gone);
    expect(chatReadEpisode(temp.db, id, gone)).toBe("changed");
  });
});
