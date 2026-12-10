import { EngineError, type TextEngine } from "@sondine/engines";
import { Context, Layer } from "effect";

// One text server at a time (ADR 028's guard, ADR 064): the journal's model
// and the dictation's cleanup run the same `llama-server`, each on its own
// socket. A dictation is the user waiting: its cleanup lets an idle journal
// model go (the scheduler loads it again for its next pass), never one at
// work or starting. The journal, before it loads, lets the cleanup's model
// go, waiting for one still starting so that it never runs beside it; a
// dictation then cleaning gives its text as it was said.
//
// A start claims its turn before its server exists (an engine reads
// « absent » until it spawns): the other side counts a claim younger than
// `CLAIM_MS` as a server about to run.

/** How long a claimed start counts as a server about to run, though none is seen yet. */
const CLAIM_MS = 15_000;
/** How often the journal looks again at a cleanup server still starting. */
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

/** Before either registered: no engine. */
const none = (): TextEngine | null => null;

export function textServerTurns(
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): TextServerTurnsService {
  let cleanup = none;
  let journal = none;
  /** When each side last claimed a start; a claim counts `CLAIM_MS`. */
  const claims = { journal: -Infinity, cleanup: -Infinity };
  const claimed = (kind: keyof typeof claims) => now() - claims[kind] < CLAIM_MS;
  return {
    registerCleanup: (engine) => {
      cleanup = engine;
    },
    registerJournal: (engine) => {
      journal = engine;
    },
    beforeJournal: async () => {
      // Claimed first: no cleanup starts while the journal waits for its turn.
      claims.journal = now();
      const engine = cleanup();
      if (engine === null) return;
      // A cleanup server still starting: let it come up, then let it go.
      while (claimed("cleanup") && engine.state() === "absent") await sleep(POLL_MS);
      while (engine.state() === "loading") await sleep(POLL_MS);
      if (engine.state() !== "absent") await engine.unload();
      claims.cleanup = -Infinity;
      claims.journal = now();
    },
    beforeCleanup: async () => {
      const engine = journal();
      const state = engine?.state() ?? "absent";
      if (state === "busy" || state === "loading" || (state === "absent" && claimed("journal"))) {
        throw new EngineError("worker_running", "the journal's model is working", {
          reason: "journal",
        });
      }
      claims.cleanup = now();
      if (engine !== null && state !== "absent") await engine.unload();
    },
  };
}

export const textServerTurnsLayer = Layer.sync(TextServerTurns, () => textServerTurns());
