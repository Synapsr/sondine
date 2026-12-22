import type {
  CloudEngine,
  ComputeBillingInput,
  ComputeBillingOutcome,
  ComputeConnectOutcome,
  ComputeDestination,
  ComputeJoinOutcome,
  DeviceMode,
  ComputeQuota,
  ComputeEngines,
  ComputeStatus,
  ComputeWave,
} from "@sondine/api";
import { computeSettings, setComputeSettings, type ComputeSettings } from "@sondine/db";
import { DICOW_MANIFEST, EngineError, NEMOTRON_MANIFEST, type AsrEngine } from "@sondine/engines";
import {
  billingPage,
  claimPlace,
  createRemoteAsrEngine,
  hello,
  leavePlace,
  listEngines,
  parseServerLink,
  readQuota,
  readWave,
  RefusedError,
  startTrial,
  Token,
  type Fetch,
  type RemoteLocality,
  type ServerAddress,
  type ServerLink,
} from "@sondine/engines/remote";
import { createHash } from "node:crypto";
import { Context, Effect, Layer } from "effect";
import { CLOUD_BETA } from "../../shared/cloud";
import { Database } from "../database";
import { log } from "../log";
import { settleDefaultEngine } from "./default-engine";

// Where the final transcription runs (ADR 040): this Mac unless the user
// chose a machine of theirs or the beta. Nothing here reaches the network
// before one of those calls: reading the choice, or whether a beta exists in
// this build, is local.

export interface ComputeService {
  status(): ComputeStatus;
  /** The chosen server's engine; null while transcription runs on this Mac. */
  engine(): AsrEngine | null;
  /** False: that destination is not set up. `deviceMode` goes with `device`. */
  choose(destination: ComputeDestination, deviceMode?: DeviceMode): boolean;
  /** Which transcription this Mac makes when it makes one. */
  deviceMode(): DeviceMode;
  /** Checks the link's server, then keeps it and sends transcription there. */
  connect(link: string): Promise<ComputeConnectOutcome>;
  /** Forgets the user's machine. */
  disconnect(): void;
  /** Takes one of the beta's places (or connects an invite link/token), then sends transcription there. */
  joinBeta(invite?: string): Promise<ComputeJoinOutcome>;
  /** Gives the place back, and forgets it whatever the server says. */
  leaveBeta(): Promise<void>;
  /** Reads the active remote destination's quota; null on this Mac or when unavailable. */
  quota(): Promise<ComputeQuota | null>;
  /** How full the Cloud's wave is (ADR 047); null without one, or when it does not answer. */
  wave(): Promise<ComputeWave | null>;
  /**
   * What the Cloud's server lets choose (ADR 066), asked of it: nothing when it
   * runs one engine, does not say, or does not answer.
   */
  engines(): Promise<ComputeEngines>;
  setEngine(engine: CloudEngine): Promise<ComputeEngines>;
  /** A Stripe page for this Mac's place, for the browser; the app never calls Stripe itself. */
  billing(
    input: ComputeBillingInput,
  ): Promise<{ readonly url: string } | { readonly outcome: ComputeBillingOutcome }>;
  /** Called after each change of where transcription runs. */
  onChanged(listener: () => void): void;
  /** Called when the server says this place has hours to transcribe with. */
  onHoursLeft(listener: () => void): void;
}

export class Compute extends Context.Service<Compute, ComputeService>()("sondine/core/Compute") {}

export interface ComputeOptions {
  /** The beta's server; `CLOUD_BETA` by default. */
  readonly beta?: ServerAddress | null;
  readonly fetch?: Fetch;
  /**
   * The models folder: an install from before ADR 067 that never chose gets
   * Nemotron when its file is there, DiCoW otherwise (`settleDefaultEngine`).
   */
  readonly modelsDir?: string;
  readonly now?: () => number;
}

/** The engine each choice names, by the id a compute server gives it (ADR 066). */
export const CLOUD_ENGINE_IDS: Readonly<Record<CloudEngine, string>> = {
  efficient: DICOW_MANIFEST.id,
  multilingual: NEMOTRON_MANIFEST.id,
};

const failed = (error: unknown) => (error instanceof EngineError ? error.code : "internal");

export const computeLayer = (options: ComputeOptions = {}) =>
  Layer.effect(
    Compute,
    Effect.gen(function* () {
      const db = yield* Database;
      const beta = options.beta === undefined ? CLOUD_BETA : options.beta;
      const now = options.now ?? Date.now;
      if (options.modelsDir !== undefined) {
        const settled = settleDefaultEngine(db, options.modelsDir, now());
        if (settled === "nemotron" || settled === "dicow") {
          log.info("compute.default-engine", { deviceMode: settled });
        }
      }
      const network = options.fetch === undefined ? {} : { fetch: options.fetch };
      const listeners: (() => void)[] = [];
      const hoursListeners: (() => void)[] = [];
      let engine: { readonly key: string; readonly engine: AsrEngine } | null = null;

      // Counts every choice: one made while a server was answering wins over its answer.
      let choice = 0;

      const save = (change: Partial<ComputeSettings>) => {
        choice += 1;
        const before = computeSettings(db);
        const next = { ...before, ...change };
        setComputeSettings(db, next, now());
        log.info("compute.changed", {
          destination: next.destination,
          deviceMode: next.deviceMode,
          cloudEngine: next.cloudEngine,
        });
        for (const listener of listeners) listener();
      };

      /** Only the engines this Mac has words for, and only when there are two to choose from. */
      const offeredEngines = async (): Promise<ComputeEngines> => {
        const { beta: place, cloudEngine } = computeSettings(db);
        const listed = place === null ? null : await listEngines(place, network).catch(() => null);
        const ids = new Set(listed?.map(({ id }) => id) ?? []);
        const known = (["efficient", "multilingual"] as const).filter((kind) =>
          ids.has(CLOUD_ENGINE_IDS[kind]),
        );
        return { offered: known.length > 1 ? known : [], chosen: cloudEngine };
      };

      return Compute.of({
        status: () => {
          const { destination, deviceMode, own, beta: place } = computeSettings(db);
          return {
            destination,
            deviceMode,
            own: own === null ? null : { name: own.name, host: new URL(own.endpoint).host },
            beta: {
              available: beta !== null,
              joined: place !== null,
              invited: place?.invited === true,
              // The prefix of the token's hash the server's `list` shows: it names the place,
              // and gives nothing to use it with.
              reference:
                place === null
                  ? null
                  : createHash("sha256").update(place.token).digest("hex").slice(0, 12),
            },
          };
        },
        engine: () => {
          const settings = computeSettings(db);
          const { destination } = settings;
          const link = destination === "device" ? null : settings[destination];
          if (link === null || destination === "device") return null;
          const locality: RemoteLocality = destination;
          const key = JSON.stringify([locality, link]);
          if (engine?.key !== key) {
            const prefer = () => CLOUD_ENGINE_IDS[computeSettings(db).cloudEngine];
            engine = {
              key,
              engine: createRemoteAsrEngine({ link, locality, prefer, ...network }),
            };
          }
          return engine.engine;
        },
        choose: (destination, deviceMode) => {
          const settings = computeSettings(db);
          if (destination !== "device" && settings[destination] === null) return false;
          save(
            destination === "device" && deviceMode !== undefined
              ? { destination, deviceMode }
              : { destination },
          );
          return true;
        },
        deviceMode: () => computeSettings(db).deviceMode,
        connect: async (text) => {
          const link = parseServerLink(text);
          if (link === null) return "bad-link";
          const asked = ++choice;
          try {
            const { name } = await hello(link, network);
            if (choice !== asked) return "cancelled";
            save({ destination: "own", own: { ...link, name } });
            return "connected";
          } catch (error) {
            const code = failed(error);
            log.warn("compute.connect-failed", { code });
            if (code === "network_unavailable") return "offline";
            return code === "unauthorized" ? "refused" : "mismatch";
          }
        },
        disconnect: () => {
          const { destination } = computeSettings(db);
          save({ own: null, destination: destination === "own" ? "device" : destination });
        },
        joinBeta: async (invite) => {
          if (beta === null) return "closed";
          const trimmed = invite?.trim() ?? "";
          if (trimmed !== "") {
            let link: ServerLink | null = null;
            const parsedLink = parseServerLink(trimmed);
            if (parsedLink !== null) {
              if (
                parsedLink.endpoint !== beta.endpoint ||
                parsedLink.serverKey !== beta.serverKey
              ) {
                return "mismatch";
              }
              link = parsedLink;
            } else {
              const rawToken = Token.safeParse(trimmed);
              if (rawToken.success) link = { ...beta, token: rawToken.data };
            }
            if (link === null) return "bad-link";
            const previous = computeSettings(db).beta;
            const asked = ++choice;
            try {
              const { name } = await hello(link, network);
              if (choice !== asked) return "cancelled";
              save({ destination: "beta", beta: { ...link, name, invited: true } });
              // Release any previously claimed open-beta place when moving to an invited plan.
              if (previous !== null && previous.invited !== true && previous.token !== link.token) {
                await leavePlace(previous, network).catch(() => undefined);
              }
              return "joined";
            } catch (error) {
              const refusal = error instanceof RefusedError ? error.refusal : null;
              const code = failed(error);
              log.warn("compute.join-failed", { code });
              if (refusal === "closed" || refusal === "busy" || refusal === "quota") return refusal;
              if (code === "network_unavailable") return "offline";
              return code === "unauthorized" ? "refused" : "mismatch";
            }
          }
          const { beta: place } = computeSettings(db);
          if (place !== null) {
            save({ destination: "beta" });
            return "joined";
          }
          const asked = ++choice;
          try {
            // A place of the wave with its trial (ADR 047); a server without a wave keeps the beta.
            const token = await startTrial(beta, network).catch((error: unknown) => {
              const refusal = error instanceof RefusedError ? error.refusal : null;
              if (refusal === "closed" || failed(error) === "server_mismatch") {
                return claimPlace(beta, network);
              }
              throw error;
            });
            if (choice !== asked) {
              // Nobody wants this place any more: it goes to someone else.
              await leavePlace({ ...beta, token }, network).catch(() => undefined);
              return "cancelled";
            }
            save({ destination: "beta", beta: { ...beta, token, name: "Sondine" } });
            return "joined";
          } catch (error) {
            const refusal = error instanceof RefusedError ? error.refusal : null;
            log.warn("compute.join-failed", { code: failed(error) });
            if (refusal === "full" || refusal === "closed" || refusal === "busy") return refusal;
            return failed(error) === "network_unavailable" ? "offline" : "mismatch";
          }
        },
        leaveBeta: async () => {
          const { destination, beta: place } = computeSettings(db);
          const away = destination === "beta" ? "device" : destination;
          // The server erases the place only if nothing binds it (a beta place, a trial never
          // used). One it keeps (paid, used, given) keeps its link here too, or nobody could
          // ever reach its plan again: this Mac only stops sending to it.
          const left =
            place === null ||
            (await leavePlace(place, network).then(
              () => true,
              () => false,
            ));
          save(left ? { beta: null, destination: away } : { destination: away });
        },
        // The Cloud place's, wherever transcription runs now: its plan and its pages go with it.
        quota: async () => {
          const link = computeSettings(db).beta;
          if (link === null) return null;
          const quota = await readQuota(link, network).catch(() => null);
          const left =
            quota === null || quota.limitSeconds === null
              ? quota !== null
              : quota.limitSeconds - quota.usedSeconds + quota.extraSeconds > 0;
          // Paid, renewed or topped up: what waited for hours may go now.
          if (left) for (const listener of hoursListeners) listener();
          return quota;
        },
        wave: async () => {
          if (beta === null) return null;
          return readWave(beta, network).catch(() => null);
        },
        engines: () => offeredEngines(),
        setEngine: async (cloudEngine) => {
          save({ cloudEngine });
          return offeredEngines();
        },
        billing: async ({ page, locale }) => {
          const { beta: place } = computeSettings(db);
          if (place === null) return { outcome: "closed" };
          try {
            const url = await billingPage(
              place,
              page === "portal"
                ? { kind: "portal", locale }
                : { kind: "checkout", item: page, locale },
              network,
            );
            return { url };
          } catch (error) {
            const refusal = error instanceof RefusedError ? error.refusal : null;
            log.warn("compute.billing-failed", { code: failed(error) });
            if (refusal === "not_allowed") return { outcome: "not-allowed" };
            if (refusal === "closed" || refusal === "unauthorized") return { outcome: "closed" };
            if (refusal === "billing_unavailable" || failed(error) === "network_unavailable") {
              return { outcome: "unavailable" };
            }
            return { outcome: "mismatch" };
          }
        },
        onChanged: (listener) => {
          listeners.push(listener);
        },
        onHoursLeft: (listener) => {
          hoursListeners.push(listener);
        },
      });
    }),
  );
