import type { Database } from "./database";
import { str } from "./rows";

// Where the final transcription runs (ADR 040): this Mac, always, unless the
// user chose a compute server. A server's token is kept here, beside the
// transcripts it produced: whoever reads this database already has those.

export const COMPUTE_DESTINATIONS = ["device", "own", "beta"] as const;
export type ComputeDestination = (typeof COMPUTE_DESTINATIONS)[number];

/**
 * On this Mac: Nemotron, from 32 GB, or DiCoW, the efficient engine, on
 * every Mac (ADR 067), which the user picks; never chosen for them.
 */
export const DEVICE_MODES = ["nemotron", "dicow"] as const;
export type DeviceMode = (typeof DEVICE_MODES)[number];

/**
 * On a server that runs both (ADR 066): `efficient`, DiCoW, the default, or
 * `multilingual`, Nemotron. Kept whatever the destination.
 */
export const CLOUD_ENGINES = ["efficient", "multilingual"] as const;
export type CloudEngine = (typeof CLOUD_ENGINES)[number];

export interface ComputeServer {
  readonly endpoint: string;
  /** Its public key, base64url. */
  readonly serverKey: string;
  readonly token: string;
  readonly name: string;
  /** True when joined via a Wave 1 invite link/code (never sends `leave` on disconnect). */
  readonly invited?: boolean;
}

export interface ComputeSettings {
  readonly destination: ComputeDestination;
  /** Which transcription "this Mac" makes; kept while a server takes its place. */
  readonly deviceMode: DeviceMode;
  readonly cloudEngine: CloudEngine;
  readonly own: ComputeServer | null;
  readonly beta: ComputeServer | null;
}

const KEY = "compute";
/**
 * Before any choice: this Mac, with DiCoW, the first run's default on every
 * Mac (ADR 067). Nothing runs until the user downloads its model; an install
 * from before keeps Nemotron when its file is there (core's `settleDefaultEngine`).
 */
const ON_DEVICE: ComputeSettings = {
  destination: "device",
  deviceMode: "dicow",
  cloudEngine: "efficient",
  own: null,
  beta: null,
};

function server(value: unknown): ComputeServer | null {
  if (typeof value !== "object" || value === null) return null;
  const { endpoint, serverKey, token, name, invited } = value as Record<string, unknown>;
  if (
    typeof endpoint !== "string" ||
    typeof serverKey !== "string" ||
    typeof token !== "string" ||
    typeof name !== "string"
  ) {
    return null;
  }
  return invited === true
    ? { endpoint, serverKey, token, name, invited: true }
    : { endpoint, serverKey, token, name };
}

export function computeSettings(db: Database): ComputeSettings {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return ON_DEVICE;
  const value: unknown = JSON.parse(str(row, "value"));
  // A choice was made: an unreadable one is this Mac with Nemotron, as before ADR 067.
  if (typeof value !== "object" || value === null) return { ...ON_DEVICE, deviceMode: "nemotron" };
  const stored = value as Record<string, unknown>;
  const own = server(stored["own"]);
  const beta = server(stored["beta"]);
  // Anything unreadable means this Mac: nothing leaves without a clear choice.
  const destination =
    (stored["destination"] === "own" && own !== null) ||
    (stored["destination"] === "beta" && beta !== null)
      ? (stored["destination"] as ComputeDestination)
      : "device";
  // The migrations `device_modes` and `light_to_dicow` named every stored mode once (ADR 067).
  const deviceMode: DeviceMode = stored["deviceMode"] === "dicow" ? "dicow" : "nemotron";
  const cloudEngine: CloudEngine =
    stored["cloudEngine"] === "multilingual" ? "multilingual" : "efficient";
  return { destination, deviceMode, cloudEngine, own, beta };
}

export function setComputeSettings(db: Database, settings: ComputeSettings, nowMs: number): void {
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(settings), nowMs);
}
