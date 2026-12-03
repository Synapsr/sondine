import { ORGANIZE_DAYS } from "@sondine/core/organize";
import { loadJournalItems } from "@sondine/db";
import { Context, Effect, Layer } from "effect";
import { Database } from "../database";
import { log } from "../log";
import { MainChannel } from "../main-channel";
import { CHECK_INTERVAL_MS, makeProactive, type Proactive } from "./proactive";

// The agent that speaks first in core (ADR 027, amended 2026-12-03): a timer
// that compares a date every 10 minutes, and reads the open commitments once
// a day when the user said yes. No model, no admission: an SQL read.

const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");

export class ProactiveAgent extends Context.Service<ProactiveAgent, Proactive>()(
  "sondine/core/ProactiveAgent",
) {}

export const proactiveLayer = Layer.effect(
  ProactiveAgent,
  Effect.gen(function* () {
    const db = yield* Database;
    const main = yield* MainChannel;
    const proactive = makeProactive({
      db,
      commitments: async () => {
        const toMs = Date.now();
        return loadJournalItems(db, {
          fromMs: toMs - ORGANIZE_DAYS * DAY_MS,
          toMs,
          kind: "commitment",
        }).map((item) => {
          const voice = (ref: string | null) =>
            ref === null ? null : { self: item.voices[ref]?.self === true };
          return {
            status: item.status,
            due: item.due,
            startMs: item.startMs,
            who: voice(item.whoRef),
            to: voice(item.toRef),
          };
        });
      },
      clock: (nowMs) => {
        const at = new Date(nowMs);
        return {
          day: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
          hour: at.getHours(),
        };
      },
      announce: (note) => main.post({ type: "proactive-note", ...note }),
      log: (event, fields) => log.info(event, fields),
    });
    const look = () =>
      void proactive.check().catch((error: unknown) =>
        log.warn("proactive.look-failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    look();
    const timer = setInterval(look, CHECK_INTERVAL_MS);
    yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(timer)));
    return ProactiveAgent.of(proactive);
  }),
);
