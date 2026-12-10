import { EngineError, type TextEngine } from "@sondine/engines";
import { Context, Layer } from "effect";

// One text server at a time (ADR 028's guard, ADR 064): the journal's model
// and the dictation's cleanup run the same `llama-server`, each on its own
// socket. A dictation is the user waiting: its cleanup lets an idle journal
// model go (the scheduler loads it again for its next pass), never one at
// work. The journal, before it loads, lets the cleanup's model go; a
// dictation then cleaning gives its text as it was said.

export interface TextServerTurnsService {
  /** The cleanup's engine as it is now: what the journal lets go before it loads. */
  registerCleanup(engine: () => TextEngine | null): void;
  /** The journal's engine as it is now: what a cleanup lets go when it is idle. */
  registerJournal(engine: () => TextEngine | null): void;
  /** Before the journal's server starts. */
  beforeJournal(): Promise<void>;
  /** Before the cleanup's server starts: refused while the journal's model works. */
  beforeCleanup(): Promise<void>;
}

export class TextServerTurns extends Context.Service<TextServerTurns, TextServerTurnsService>()(
  "sondine/core/TextServerTurns",
) {}

/** Before either registered: no engine. */
const none = (): TextEngine | null => null;

export function textServerTurns(): TextServerTurnsService {
  let cleanup = none;
  let journal = none;
  return {
    registerCleanup: (engine) => {
      cleanup = engine;
    },
    registerJournal: (engine) => {
      journal = engine;
    },
    beforeJournal: async () => {
      const engine = cleanup();
      if (engine !== null && engine.state() !== "absent") await engine.unload();
    },
    beforeCleanup: async () => {
      const engine = journal();
      if (engine === null) return;
      const state = engine.state();
      if (state === "busy" || state === "loading") {
        throw new EngineError("worker_running", "the journal's model is working", {
          reason: "journal",
        });
      }
      if (state !== "absent") await engine.unload();
    },
  };
}

export const textServerTurnsLayer = Layer.sync(TextServerTurns, textServerTurns);
