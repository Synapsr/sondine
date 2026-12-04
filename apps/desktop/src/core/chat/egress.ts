import {
  CLAUDE_HOSTS,
  claudeConfinement,
  egressProxyOnDemand,
  readClaudeAccessToken,
  signInRefresher,
  startEgressProxy,
  sweepConfinedFolders,
  type Confine,
  type EgressRefusal,
} from "@sondine/engines";
import { labSettings } from "../flow-lab";
import type { CoreConfigShape } from "../config";
import { log } from "../log";

// Claude confined (ADR 063): its CLI under Sondine's sandbox profile,
// reaching Anthropic only through this core's egress proxy, with a key per
// process. One proxy for the core, started at the first confined start. Its
// log says why it refused and how many times so far, never what was asked:
// a host name can carry what was read.

const refusals = new Map<EgressRefusal, number>();

/** A refusal's log line: its fixed reason, and the count of that reason since the core started. */
export function noteRefusal(reason: EgressRefusal): void {
  const count = (refusals.get(reason) ?? 0) + 1;
  refusals.set(reason, count);
  log.warn("confine.refused", { reason, count });
}

/** The core's one proxy, started at the first confined start (again after a failed start). */
const egressProxy = egressProxyOnDemand(() =>
  startEgressProxy({ hosts: CLAUDE_HOSTS, refused: noteRefusal }),
).get;

/** A crashed core's confined folders, removed once, at this core's first confined start. */
let swept = false;
function sweepOnce(): void {
  if (swept) return;
  swept = true;
  const count = sweepConfinedFolders();
  if (count > 0) log.info("confine.swept", { count });
}

/** The core's one refresher: the journal's starts and « Demander »'s share it. */
const refreshSignIn = signInRefresher({
  problem: (what) => log.warn(`confine.${what}`, {}),
});

/**
 * How the core starts Claude: confined outside the flow lab (whose fake is
 * no CLI of the user's), else as it is. Each confined start is preceded by
 * the sign-in's refresh, unconfined and with nothing of the user's text;
 * then Sondine hands the confined CLI the access token alone.
 */
export function claudeConfine(
  config: CoreConfigShape,
  options: {
    /** Other ports of this Mac the CLI may reach, read at each start: « Demander »'s MCP endpoint. */
    readonly ports?: () => readonly number[];
    /**
     * Keeps those ports listening until the confined process has exited:
     * taken when they are given, released by its `release`.
     */
    readonly hold?: () => () => void;
  } = {},
): Confine | undefined {
  if (import.meta.env.DEV && labSettings(config) !== null) return undefined;
  return async (command) => {
    sweepOnce();
    // Who is signed in, as the unconfined refresh said it.
    const signIn = await refreshSignIn(command);
    // Sondine reads the access token, outside; the CLI never reaches a keychain.
    const accessToken = await readClaudeAccessToken(command.env);
    const egress = await egressProxy();
    const ports = options.ports?.() ?? [];
    // Held before the profile names them, released once the process exited.
    const release = ports.length > 0 ? options.hold?.() : undefined;
    const confined = claudeConfinement({
      proxy: egress,
      accessToken,
      ports,
      cleanupRefused: (reason) => log.warn("confine.cleanup-refused", { reason }),
    })(command);
    return {
      ...confined,
      release: () => {
        confined.release?.();
        release?.();
      },
      signIn,
    };
  };
}
