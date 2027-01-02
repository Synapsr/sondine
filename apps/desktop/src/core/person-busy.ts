import { Context, Layer } from "effect";

// What the person is doing now that a transcription run while the Mac is in
// use must leave alone (ADR 067): a call, a dictation. The services that see
// them register a probe; the analysis queue asks before each job and every
// 10 s during one. No dependency, so the queue reads what the call offers and
// the dictation, which both need the queue, know.

export type BusyKind = "call" | "dictation";

export class PersonBusy extends Context.Service<
  PersonBusy,
  {
    /** `probe` says whether this goes on now; read at each look, never cached. */
    readonly register: (kind: BusyKind, probe: () => boolean) => void;
    /** A call first: it lasts longer than a dictation. Null for neither. */
    readonly now: () => BusyKind | null;
    /** A dictation goes on, in a call or not: what computes for near-live text waits (ADR 068). */
    readonly dictating: () => boolean;
  }
>()("sondine/core/PersonBusy") {}

export const personBusyLayer = Layer.sync(PersonBusy, () => {
  const probes: { readonly kind: BusyKind; readonly probe: () => boolean }[] = [];
  const going = (kind: BusyKind) =>
    probes.some((entry) => {
      if (entry.kind !== kind) return false;
      try {
        return entry.probe();
      } catch {
        return false;
      }
    });
  return PersonBusy.of({
    register: (kind, probe) => {
      probes.push({ kind, probe });
    },
    now: () => (going("call") ? "call" : going("dictation") ? "dictation" : null),
    dictating: () => going("dictation"),
  });
});
