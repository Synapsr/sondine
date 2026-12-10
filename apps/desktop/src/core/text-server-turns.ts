import { EngineError, type TextEngine } from "@sondine/engines";
import { Context, Layer } from "effect";

// One text server at a time (ADR 028's guard, ADR 064): the journal's model
// and the dictation's cleanup run the same `llama-server`, each on its own
// socket. Their starts take one gate, in turn: each holds it until its
// server is up (its engine no longer « absent »), or `START_MS`, so the
// other always sees it. A dictation is the user waiting: its cleanup lets an
// idle journal model go (the scheduler loads it again for its next pass),
// never one at work or starting. The journal, before it loads, lets the
// cleanup's model go; a dictation then cleaning gives its text as said.

/** How long a start holds the gate while its server is not up yet. */
const START_MS = 15_000;
/** How often a held gate looks whether its server is up. */
const POLL_MS = 100;

export interface TextServerTurnsService {
  /** The cleanup's engine as it is now: what the journal lets go before it loads. */
  registerCleanup(engine: () => TextEngine | null): void;
  /** The journal's engine as it is now: what a cleanup lets go when it is idle. */
  registerJournal(engine: () => TextEngine | null): void;
  /** Before the journal's server starts. */
  beforeJournal(): Promise<void>;
  /** Before the cleanup's server starts: refused while the journal's model works or starts. */
  beforeCleanup(): Promise<void>;
}

export class TextServerTurns extends Context.Service<TextServerTurns, TextServerTurnsService>()(
  "sondine/core/TextServerTurns",
) {}

/** Until the gate's own opener is set. */
const nothing = (): void => undefined;

/** Before either registered: no engine. */
const none = (): TextEngine | null => null;

export function textServerTurns(
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): TextServerTurnsService {
  let cleanup = none;
  let journal = none;
  let gate: Promise<void> = Promise.resolve();

  /** Waits for the gate, takes it; `start` runs, then the gate is held until `mine` is up. */
  const turn = async (mine: () => TextEngine | null, start: () => Promise<void>) => {
    const before = gate;
    let open: () => void = nothing;
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    await before;
    try {
      await start();
    } catch (error) {
      open();
      throw error;
    }
    // Held while the server spawns: the other side then sees it.
    void (async () => {
      const until = now() + START_MS;
      while (now() < until && (mine()?.state() ?? "absent") === "absent") await sleep(POLL_MS);
      open();
    })();
  };

  return {
    registerCleanup: (engine) => {
      cleanup = engine;
    },
    registerJournal: (engine) => {
      journal = engine;
    },
    beforeJournal: () =>
      turn(
        () => journal(),
        async () => {
          const engine = cleanup();
          if (engine === null) return;
          while (engine.state() === "loading") await sleep(POLL_MS);
          if (engine.state() !== "absent") await engine.unload();
        },
      ),
    beforeCleanup: () =>
      turn(
        () => cleanup(),
        async () => {
          const engine = journal();
          const state = engine?.state() ?? "absent";
          if (state === "busy" || state === "loading") {
            throw new EngineError("worker_running", "the journal's model is working", {
              reason: "journal",
            });
          }
          if (engine !== null && state !== "absent") await engine.unload();
        },
      ),
  };
}

export const textServerTurnsLayer = Layer.sync(TextServerTurns, () => textServerTurns());
