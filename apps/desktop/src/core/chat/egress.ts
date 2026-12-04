import {
  CLAUDE_HOSTS,
  claudeConfinement,
  readClaudeAccessToken,
  signInRefresher,
  startEgressProxy,
  type Confine,
  type EgressProxy,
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

let proxy: Promise<EgressProxy> | null = null;
const refusals = new Map<EgressRefusal, number>();

/** A refusal's log line: its fixed reason, and the count of that reason since the core started. */
export function noteRefusal(reason: EgressRefusal): void {
  const count = (refusals.get(reason) ?? 0) + 1;
  refusals.set(reason, count);
  log.warn("confine.refused", { reason, count });
}

function egressProxy(): Promise<EgressProxy> {
  proxy ??= startEgressProxy({ hosts: CLAUDE_HOSTS, refused: noteRefusal });
  return proxy;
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
export function claudeConfine(config: CoreConfigShape): Confine | undefined {
  if (import.meta.env.DEV && labSettings(config) !== null) return undefined;
  return async (command) => {
    // Who is signed in, as the unconfined refresh said it.
    const signIn = await refreshSignIn(command);
    // Sondine reads the access token, outside; the CLI never reaches a keychain.
    const accessToken = await readClaudeAccessToken(command.env);
    const egress = await egressProxy();
    return {
      ...claudeConfinement({
        proxy: egress,
        accessToken,
        cleanupRefused: (reason) => log.warn("confine.cleanup-refused", { reason }),
      })(command),
      signIn,
    };
  };
}
