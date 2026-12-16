import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { IslandCall, IslandCard, IslandView } from "../shared/call-island";
import { createNotch, type NotchActions } from "./notch";

/** A helper that records what main wrote, and says what the test makes it say. */
class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4242;
  readonly lines: unknown[] = [];
  ended = false;
  killed: string | null = null;

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line !== "") this.lines.push(JSON.parse(line));
      }
    });
    this.stdin.on("finish", () => {
      this.ended = true;
    });
  }

  say(event: object): void {
    this.stdout.write(`${JSON.stringify(event)}\n`);
  }

  /** Exits: its output ends, then `close` comes, as Node orders them. */
  exit(code: number | null = 0, signal: string | null = null): void {
    this.stdout.once("end", () => this.emit("close", code, signal));
    this.stdout.end();
  }

  kill(signal: string): boolean {
    this.killed = signal;
    this.exit(null, signal);
    return true;
  }
}

const view = (patch: Partial<IslandView> = {}): IslandView => ({
  call: null,
  people: [
    {
      personId: 2,
      label: "Marie ?",
      monogram: "M",
      conversations: [{ episodeId: 9, when: "Hier 18:30", words: "On reprend le budget" }],
      none: null,
    },
  ],
  dismiss: { label: "Masquer pour cet appel", callId: 4 },
  card: null,
  openOnHover: true,
  context: null,
  ...patch,
});

/** The same people, for another call of core's. */
const forCall = (callId: number) => view({ dismiss: { label: "Masquer pour cet appel", callId } });

const call = (patch: Partial<IslandCall> = {}): IslandCall => ({
  callId: "discord-1",
  bundleId: "com.hnc.Discord",
  title: "Appel Discord",
  detail: "À l’écoute",
  monogram: "D",
  on: true,
  toggle: "Écouter cet appel",
  announce: true,
  episode: { episodeId: 31, open: "Ouvrir", end: "Terminer" },
  mute: "Ne plus prévenir",
  consent: "Prévenez votre interlocuteur",
  annotation: null,
  ...patch,
});

/** An annotation filming over the call (ADR 065). */
const annotation = (patch: Partial<NonNullable<IslandCall["annotation"]>> = {}) => ({
  state: "filming" as const,
  since: 1_793_610_000_000,
  pen: false,
  title: "Annotation",
  pause: "En pause",
  penLabel: "Crayon",
  discard: "Supprimer l’annotation",
  confirm: "Supprimer ?",
  ...patch,
});

const card = (patch: Partial<IslandCard> = {}): IslandCard => ({
  key: "ended:1",
  bundleId: null,
  title: "Appel Discord terminé",
  detail: "32 min enregistrées",
  monogram: "D",
  actions: [
    { action: "open-episode", label: "Ouvrir", episodeId: 31 },
    { action: "end-episode", label: "Terminer", episodeId: 31 },
  ],
  ...patch,
});

/** A view of the call alone, or a card alone. */
const alone = (patch: Partial<IslandView>) => view({ people: [], dismiss: null, ...patch });

/** What the island takes files and ⌘V for, and says (ADR 053). */
const context = (episodeId: number) => ({
  episodeId,
  hint: "Déposez des fichiers ou ⌘V",
  release: "Relâchez",
  adding: "Ajout…",
});

/** The outcomes main told a helper. */
const flashes = (helper: FakeHelper) =>
  helper.lines.filter((line) => (line as { type: string }).type === "flash");

/** Lets stream events reach their listeners. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup(options: { stopGraceMs?: number } = {}) {
  const helpers: FakeHelper[] = [];
  const logged: { event: string; fields: object | undefined }[] = [];
  const actions: NotchActions = {
    openEpisode: vi.fn(),
    openPerson: vi.fn(),
    dismissCall: vi.fn(),
    setCall: vi.fn(),
    muteCall: vi.fn(),
    endEpisode: vi.fn(),
    resume: vi.fn(),
    cardDone: vi.fn(),
    annotationPen: vi.fn(),
    discardAnnotation: vi.fn(),
    addContext: vi.fn<NotchActions["addContext"]>(async () => ({ text: "Ajouté", ok: true })),
  };
  const icons = new Map<string, string>();
  const onAvailable = vi.fn();
  const notch = createNotch({
    binary:
      "/Applications/Sondine.app/Contents/Helpers/Sondine Notch.app/Contents/MacOS/sondine-notch",
    actions,
    icon: (bundleId) => icons.get(bundleId) ?? null,
    onAvailable,
    log: (event, fields) => logged.push({ event, fields }),
    // The fake stands in for the parts of a child process main uses.
    spawn: () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper as unknown as ChildProcess;
    },
    ...options,
  });
  return { notch, helpers, logged, actions, icons, onAvailable };
}

describe("the notch helper", () => {
  it("starts with the first view, numbers each new one, and skips repeats", async () => {
    const { notch, helpers } = setup();
    notch.update(view());
    notch.update(view());
    notch.update(view({ dismiss: { label: "Hide for this call", callId: 4 } }));
    await settle();
    expect(helpers).toHaveLength(1);
    expect(helpers[0]?.lines).toEqual([
      {
        type: "show",
        view: 1,
        call: null,
        // Her name alone: her conversations stay in the menu (ADR 053).
        people: [{ personId: 2, label: "Marie ?", monogram: "M" }],
        dismiss: { label: "Masquer pour cet appel", callId: 4 },
        card: null,
        openOnHover: true,
        context: null,
      },
      expect.objectContaining({ view: 2, dismiss: { label: "Hide for this call", callId: 4 } }),
    ]);
  });

  it("gives the call's recording what was dropped or pasted, and says how it went (ADR 053)", async () => {
    const { notch, helpers, actions } = setup();
    notch.update(alone({ call: call(), context: context(31) }));
    await settle();
    const helper = helpers[0]!;
    // The helper gets the words, never the episode.
    expect(helper.lines[0]).toMatchObject({
      context: { hint: "Déposez des fichiers ou ⌘V", release: "Relâchez", adding: "Ajout…" },
    });
    vi.mocked(actions.addContext)
      .mockResolvedValueOnce({ text: "2 éléments ajoutés à la conversation", ok: true })
      .mockResolvedValueOnce({ text: "Presse-papiers vide", ok: false });
    helper.say({
      type: "drop",
      view: 1,
      request: 1,
      paths: ["/a.pdf", "/b.png"],
      link: null,
      more: 1,
    });
    await settle();
    // The call's detail changed meanwhile: the same call, the same recording.
    notch.update(alone({ call: call({ detail: "En pause" }), context: context(31) }));
    helper.say({ type: "paste", view: 1, request: 2 });
    await settle();
    expect(actions.addContext).toHaveBeenNthCalledWith(
      1,
      { episodeId: 31 },
      { kind: "drop", paths: ["/a.pdf", "/b.png"], link: null, more: 1 },
    );
    expect(actions.addContext).toHaveBeenNthCalledWith(2, { episodeId: 31 }, { kind: "paste" });
    expect(flashes(helper)).toEqual([
      { type: "flash", request: 1, text: "2 éléments ajoutés à la conversation", ok: true },
      { type: "flash", request: 2, text: "Presse-papiers vide", ok: false },
    ]);
    // No recording any more: still answered, with nowhere to add.
    notch.update(alone({ call: call({ episode: null }), context: null }));
    helper.say({ type: "paste", view: 3, request: 3 });
    await settle();
    expect(actions.addContext).toHaveBeenLastCalledWith("gone", { kind: "paste" });
  });

  it("never sends a drop made on one call's view to another call's recording", async () => {
    const { notch, helpers, actions } = setup();
    notch.update(alone({ call: call(), context: context(31) }));
    await settle();
    // Another call, another recording, before the drop on the first reached main.
    notch.update(alone({ call: call({ callId: "zoom-2" }), context: context(99) }));
    const helper = helpers[0]!;
    helper.say({ type: "drop", view: 1, request: 1, paths: ["/a.pdf"], link: null, more: 0 });
    await settle();
    expect(actions.addContext).toHaveBeenCalledWith("moved", expect.anything());
    expect(actions.addContext).not.toHaveBeenCalledWith({ episodeId: 99 }, expect.anything());
    // Made on the new view, it goes there.
    helper.say({ type: "paste", view: 2, request: 2 });
    await settle();
    expect(actions.addContext).toHaveBeenLastCalledWith({ episodeId: 99 }, { kind: "paste" });
  });

  it("names the gesture each outcome answers, and says it only while its recording shows", async () => {
    const { notch, helpers, actions } = setup();
    const answers: ((flash: { text: string; ok: boolean }) => void)[] = [];
    vi.mocked(actions.addContext).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    notch.update(alone({ call: call(), context: context(31) }));
    await settle();
    const helper = helpers[0]!;
    // Two at once, the first answering last: each answer names its own gesture,
    // so the helper never takes the drop's for the paste's.
    helper.say({ type: "drop", view: 1, request: 7, paths: ["/big.mov"], link: null, more: 0 });
    helper.say({ type: "paste", view: 1, request: 8 });
    await settle();
    answers[1]?.({ text: "Ajouté à la conversation", ok: true });
    await settle();
    answers[0]?.({ text: "Fichier trop volumineux (1 Go au plus)", ok: false });
    await settle();
    expect(flashes(helper)).toEqual([
      { type: "flash", request: 8, text: "Ajouté à la conversation", ok: true },
      { type: "flash", request: 7, text: "Fichier trop volumineux (1 Go au plus)", ok: false },
    ]);
    // Added to the first call's recording, answered once the island shows another call.
    helper.say({ type: "paste", view: 1, request: 9 });
    await settle();
    notch.update(alone({ call: call({ callId: "zoom-2" }), context: context(99) }));
    answers[2]?.({ text: "Ajouté à la conversation", ok: true });
    await settle();
    expect(flashes(helper)).toHaveLength(2);
  });

  it("says nothing to a helper that has been hidden since", async () => {
    const { notch, helpers, actions } = setup();
    let answer: (flash: { text: string; ok: boolean }) => void = () => undefined;
    vi.mocked(actions.addContext).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    notch.update(alone({ call: call(), context: context(31) }));
    await settle();
    helpers[0]?.say({ type: "paste", view: 1, request: 1 });
    await settle();
    notch.update(null);
    answer({ text: "Ajouté", ok: true });
    await settle();
    expect(flashes(helpers[0]!)).toEqual([]);
  });

  it("acts on a click on the view it shows, and on nothing else", async () => {
    const { notch, helpers, actions } = setup();
    notch.update(view({ call: call() }));
    await settle();
    const helper = helpers[0]!;
    helper.say({ type: "open-episode", view: 1, episodeId: 31 });
    helper.say({ type: "open-person", view: 1, personId: 2 });
    helper.say({ type: "dismiss", view: 1, callId: 4 });
    // An id the view does not hold (her conversations are not in the island),
    // a replaced view, a malformed line.
    helper.say({ type: "open-episode", view: 1, episodeId: 9 });
    notch.update(view({ call: call(), openOnHover: false }));
    helper.say({ type: "open-person", view: 1, personId: 2 });
    helper.stdout.write("{not json}\n");
    await settle();
    expect(actions.openEpisode).toHaveBeenCalledTimes(1);
    expect(actions.openEpisode).toHaveBeenCalledWith(31);
    expect(actions.openPerson).toHaveBeenCalledTimes(1);
    expect(actions.dismissCall).toHaveBeenCalledWith(4);
  });

  it("hides by closing stdin, ignores clicks after, and starts again for the next call", async () => {
    const { notch, helpers, actions } = setup();
    notch.update(view());
    await settle();
    notch.update(null);
    await settle();
    expect(helpers[0]?.ended).toBe(true);
    helpers[0]?.say({ type: "dismiss", view: 1, callId: 4 });
    await settle();
    expect(actions.dismissCall).not.toHaveBeenCalled();
    helpers[0]?.exit(0);
    notch.update(forCall(5));
    await settle();
    expect(helpers).toHaveLength(2);
    expect(helpers[1]?.lines).toEqual([expect.objectContaining({ view: 2 })]);
  });

  it("waits for the displays to change after the helper found no notch", async () => {
    const { notch, helpers } = setup();
    notch.update(view());
    await settle();
    // Its last words, right before it exits.
    helpers[0]?.say({ type: "no-notch" });
    helpers[0]?.exit(0);
    await settle();
    notch.update(forCall(5));
    expect(helpers).toHaveLength(1);
    notch.screensChanged();
    expect(helpers).toHaveLength(2);
  });

  it("looks for the notch again when the displays changed during its last moments", async () => {
    const { notch, helpers } = setup();
    notch.update(view());
    await settle();
    helpers[0]?.say({ type: "no-notch" });
    await settle();
    // The lid opens while that helper is still exiting.
    notch.screensChanged();
    helpers[0]?.exit(0);
    await settle();
    expect(helpers).toHaveLength(2);
    expect(helpers[1]?.lines).toEqual([expect.objectContaining({ type: "show" })]);
  });

  it("starts the next helper only once the one hidden has exited", async () => {
    const { notch, helpers } = setup();
    notch.update(view());
    await settle();
    notch.update(null);
    notch.update(forCall(5));
    await settle();
    expect(helpers).toHaveLength(1);
    helpers[0]?.exit(0);
    await settle();
    expect(helpers).toHaveLength(2);
    expect(helpers[1]?.lines).toEqual([
      expect.objectContaining({ dismiss: expect.objectContaining({ callId: 5 }) }),
    ]);
  });

  it("hides rather than leave an old view up when a new one cannot be sent", async () => {
    const { notch, helpers, actions, logged } = setup();
    notch.update(view());
    await settle();
    notch.update(view({ dismiss: { label: "", callId: 4 } }));
    await settle();
    expect(helpers[0]?.ended).toBe(true);
    helpers[0]?.say({ type: "dismiss", view: 1, callId: 4 });
    await settle();
    expect(actions.dismissCall).not.toHaveBeenCalled();
    expect(logged.map((entry) => entry.event)).toContain("notch.bad-view");
    helpers[0]?.exit(0);
    await settle();
    expect(helpers).toHaveLength(1);
  });

  it("does not start a failed helper again during the same call", async () => {
    const { notch, helpers, logged } = setup();
    notch.update(view());
    await settle();
    helpers[0]?.exit(1);
    await settle();
    notch.update(view({ openOnHover: false }));
    expect(helpers).toHaveLength(1);
    notch.update(forCall(5));
    expect(helpers).toHaveLength(2);
    expect(logged.map((entry) => entry.event)).toContain("notch.failed");
    // Events and categories only.
    expect(JSON.stringify(logged)).not.toMatch(/Marie|budget|Masquer/u);
  });

  it("kills a helper that does not exit once closed, and waits for it at stop", async () => {
    const { notch, helpers } = setup({ stopGraceMs: 10 });
    notch.update(view());
    await settle();
    await notch.stop();
    expect(helpers[0]?.ended).toBe(true);
    expect(helpers[0]?.killed).toBe("SIGKILL");
    notch.update(forCall(6));
    expect(helpers).toHaveLength(1);
  });

  it("carries the call's switch and buttons, and acts only on those it shows", async () => {
    const { notch, helpers, actions } = setup();
    notch.update(view({ call: call() }));
    await settle();
    const helper = helpers[0]!;
    expect(helper.lines).toEqual([
      expect.objectContaining({
        call: expect.objectContaining({ callId: "discord-1", on: true, announce: true }),
        people: [expect.objectContaining({ personId: 2 })],
      }),
    ]);
    helper.say({ type: "toggle", view: 1, callId: "discord-1", on: false });
    helper.say({ type: "end-episode", view: 1, episodeId: 31 });
    helper.say({ type: "open-episode", view: 1, episodeId: 31 });
    helper.say({ type: "mute", view: 1, callId: "discord-1" });
    // Already so, another call, another recording, a card it does not show.
    helper.say({ type: "toggle", view: 1, callId: "discord-1", on: true });
    helper.say({ type: "toggle", view: 1, callId: "zoom-1", on: false });
    helper.say({ type: "end-episode", view: 1, episodeId: 32 });
    helper.say({ type: "resume", view: 1 });
    helper.say({ type: "done", view: 1, key: "ended:1" });
    await settle();
    expect(actions.setCall).toHaveBeenCalledTimes(1);
    expect(actions.setCall).toHaveBeenCalledWith("discord-1", false);
    expect(actions.endEpisode).toHaveBeenCalledTimes(1);
    expect(actions.openEpisode).toHaveBeenCalledWith(31);
    expect(actions.muteCall).toHaveBeenCalledWith("discord-1");
    expect(actions.resume).not.toHaveBeenCalled();
    expect(actions.cardDone).not.toHaveBeenCalled();
  });

  it("carries the annotation's controls, and acts on them only while it shows (ADR 065)", async () => {
    const { notch, helpers, actions, logged } = setup();
    notch.update(alone({ call: call({ annotation: annotation() }) }));
    await settle();
    const helper = helpers[0]!;
    expect(helper.lines).toEqual([
      expect.objectContaining({
        call: expect.objectContaining({ annotation: annotation() }),
      }),
    ]);
    helper.say({ type: "annotation-pen", view: 1, on: true });
    // Already so: the view has moved on.
    helper.say({ type: "annotation-pen", view: 1, on: false });
    helper.say({ type: "annotation-discard", view: 1 });
    await settle();
    expect(actions.annotationPen).toHaveBeenCalledTimes(1);
    expect(actions.annotationPen).toHaveBeenCalledWith(true);
    expect(actions.discardAnnotation).toHaveBeenCalledTimes(1);
    // The annotation has ended: a click on its old view, or on a view without it, does nothing.
    notch.update(alone({ call: call() }));
    await settle();
    expect(helper.lines.at(-1)).toMatchObject({ view: 2, call: { annotation: null } });
    helper.say({ type: "annotation-discard", view: 1 });
    helper.say({ type: "annotation-discard", view: 2 });
    helper.say({ type: "annotation-pen", view: 2, on: true });
    await settle();
    expect(actions.discardAnnotation).toHaveBeenCalledTimes(1);
    expect(actions.annotationPen).toHaveBeenCalledTimes(1);
    expect(logged.map(({ event }) => event)).toEqual(
      expect.arrayContaining(["notch.stale-click", "notch.unknown-click"]),
    );
  });

  it("announces a call once, whatever helper shows it", async () => {
    const { notch, helpers } = setup();
    notch.update(alone({ call: call() }));
    await settle();
    expect(notch.said("discord-1")).toBe(false);
    helpers[0]?.say({ type: "ready" });
    await settle();
    expect(notch.said("discord-1")).toBe(true);
    notch.update(alone({ call: call({ on: false }) }));
    await settle();
    const announced = (helper: FakeHelper) =>
      helper.lines.map((line) => (line as { call: { announce: boolean } }).call.announce);
    expect(announced(helpers[0]!)).toEqual([true, false]);
    notch.update(null);
    helpers[0]?.exit(0);
    await settle();
    notch.update(alone({ call: call() }));
    await settle();
    expect(announced(helpers[1]!)).toEqual([false]);
  });

  it("sends the icon once it is known", async () => {
    const { notch, helpers, icons } = setup();
    notch.update(alone({ call: call() }));
    icons.set("com.hnc.Discord", "iVBORw0KGgo=");
    notch.update(alone({ call: call() }));
    await settle();
    expect(helpers[0]?.lines).toEqual([
      expect.objectContaining({ call: expect.objectContaining({ icon: null }) }),
      expect.objectContaining({ call: expect.objectContaining({ icon: "iVBORw0KGgo=" }) }),
    ]);
  });

  it("acts on a card's buttons and hears when it is done", async () => {
    const { notch, helpers, actions } = setup();
    notch.update(alone({ card: card() }));
    await settle();
    helpers[0]?.say({ type: "end-episode", view: 1, episodeId: 31 });
    await settle();
    // Its icon comes while its time runs out: it is done all the same.
    notch.update(alone({ card: card({ detail: "33 min enregistrées" }) }));
    helpers[0]?.say({ type: "done", view: 1, key: "ended:1" });
    await settle();
    expect(actions.endEpisode).toHaveBeenCalledWith(31);
    expect(actions.cardDone).toHaveBeenCalledWith("ended:1");
    notch.update(
      alone({
        card: card({
          key: "paused:1",
          actions: [{ action: "resume", label: "Reprendre l’écoute", episodeId: null }],
        }),
      }),
    );
    await settle();
    helpers[0]?.say({ type: "resume", view: 3 });
    await settle();
    expect(actions.resume).toHaveBeenCalledTimes(1);
  });

  it("says whether the island is there, so a notification may stand in", async () => {
    const { notch, helpers, onAvailable } = setup();
    expect(notch.available()).toBeNull();
    notch.update(alone({ call: call() }));
    await settle();
    expect(notch.available()).toBeNull();
    helpers[0]?.say({ type: "ready" });
    await settle();
    expect(notch.available()).toBe(true);
    expect(onAvailable).toHaveBeenCalledTimes(1);
    helpers[0]?.exit(1);
    await settle();
    expect(notch.available()).toBe(false);
    expect(onAvailable).toHaveBeenCalledTimes(2);
    // Another call: it may work again.
    notch.update(alone({ call: call({ callId: "discord-2" }) }));
    await settle();
    expect(notch.available()).toBeNull();
    helpers[1]?.say({ type: "no-notch" });
    helpers[1]?.exit(0);
    await settle();
    expect(notch.available()).toBe(false);
  });
});
