import {
  EngineError,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
  type EngineState,
  type TranscribeOptions,
} from "./contract.ts";

// One resident engine for several users (Parakeet: near-live text and the
// dictations' final pass, ADR 020): one worker, one request at a time. Each
// user gets a handle that waits its turn for every load, request and unload,
// in the order they were asked, and whose unload only lets go of the engine:
// the worker exits once no handle holds it. A handle sees "ready" while
// another one's request runs, and its request waits. The engine can be
// replaced under the handles (Parakeet v3 by Ultra): the call running ends,
// the old worker exits, and only then may the new one start, so the two are
// never in memory together.

export interface ShareOptions {
  /**
   * Users whose calls go before every call still waiting (Sondine's own
   * dictation, ADR 056: the user waits for its text); in the order they came
   * among themselves. A call already running is never interrupted.
   */
  readonly first?: readonly number[];
}

export interface SharedEngine {
  readonly handles: readonly AsrEngine[];
  /**
   * Puts `next` in place of the engine, before every call still waiting: the
   * call running ends, the old engine unloads (its worker has exited when
   * this resolves), and the calls after it go to `next`, which loads on the
   * first one. A handle's manifest is `next`'s from then on.
   */
  replace(next: AsrEngine): Promise<void>;
}

export function shareEngine(
  engine: AsrEngine,
  users: number,
  options: ShareOptions = {},
): AsrEngine[] {
  return [...shareReplaceableEngine(engine, users, options).handles];
}

export function shareReplaceableEngine(
  initial: AsrEngine,
  users: number,
  options: ShareOptions = {},
): SharedEngine {
  let engine = initial;
  const first = new Set(options.first ?? []);
  const waiting: { readonly user: number; readonly start: () => void }[] = [];
  let busy = false;
  let running: number | null = null;
  const holding = new Set<number>();

  /** The replacement's turn: before every user's. */
  const REPLACE = -1;

  const next = () => {
    if (busy) return;
    const replacing = waiting.findIndex((entry) => entry.user === REPLACE);
    const index =
      replacing === -1 ? waiting.findIndex((entry) => first.has(entry.user)) : replacing;
    const [entry] = waiting.splice(index === -1 ? 0 : index, 1);
    if (entry === undefined) return;
    busy = true;
    entry.start();
  };

  /** Runs `work` in its user's turn; a signal that aborts first gives up its turn. */
  function inTurn<T>(user: number, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cancelled = () => new EngineError("cancelled", "cancelled before its turn");
      if (signal?.aborted === true) {
        reject(cancelled());
        return;
      }
      const entry = {
        user,
        start: () => {
          signal?.removeEventListener("abort", giveUp);
          void (async () => {
            try {
              resolve(await work());
            } catch (error) {
              reject(error);
            } finally {
              busy = false;
              next();
            }
          })();
        },
      };
      // A signal that aborts while the call waits gives up its turn at once.
      const giveUp = () => {
        const index = waiting.indexOf(entry);
        if (index === -1) return;
        waiting.splice(index, 1);
        reject(cancelled());
      };
      signal?.addEventListener("abort", giveUp, { once: true });
      waiting.push(entry);
      next();
    });
  }

  const handles = Array.from({ length: users }, (_, user): AsrEngine => ({
    get manifest() {
      return engine.manifest;
    },
    get capabilities() {
      return engine.capabilities;
    },
    get resources() {
      return engine.resources;
    },
    state(): EngineState {
      const state = engine.state();
      return state === "busy" && running !== user ? "ready" : state;
    },
    pid: () => engine.pid(),
    load(signal?: AbortSignal) {
      return inTurn(
        user,
        async () => {
          const loaded = await engine.load(signal);
          holding.add(user);
          return loaded;
        },
        signal,
      );
    },
    transcribe(request: AsrRequest, options?: TranscribeOptions): Promise<AsrResult> {
      return inTurn(
        user,
        async () => {
          holding.add(user);
          running = user;
          try {
            return await engine.transcribe(request, options);
          } finally {
            running = null;
          }
        },
        options?.signal,
      );
    },
    unload() {
      return inTurn(user, async () => {
        holding.delete(user);
        if (holding.size === 0 && engine.state() !== "absent") await engine.unload();
      });
    },
  }));

  return {
    handles,
    replace: (replacement) =>
      inTurn(REPLACE, async () => {
        if (engine.state() !== "absent") await engine.unload();
        holding.clear();
        engine = replacement;
      }),
  };
}
