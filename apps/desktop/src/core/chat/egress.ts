import { homedir } from "node:os";
import {
  CLAUDE_HOSTS,
  claudeConfinement,
  startEgressProxy,
  type Confine,
  type EgressProxy,
} from "@sondine/engines";
import { labSettings } from "../flow-lab";
import type { CoreConfigShape } from "../config";
import { log } from "../log";

// Claude confined (ADR 063): its CLI under Sondine's sandbox profile,
// reaching Anthropic only through this core's egress proxy. One proxy for
// the core, started at the first confined start; it logs a refused host,
// never anything else.

let proxy: Promise<EgressProxy> | null = null;

function egressProxy(): Promise<EgressProxy> {
  proxy ??= startEgressProxy({
    hosts: CLAUDE_HOSTS,
    refused: (host) => log.warn("confine.refused-host", { host }),
  });
  return proxy;
}

/**
 * How the core starts Claude: confined outside the flow lab (whose fake is
 * no CLI of the user's), else as it is.
 */
export function claudeConfine(config: CoreConfigShape): Confine | undefined {
  if (import.meta.env.DEV && labSettings(config) !== null) return undefined;
  return async (command) =>
    claudeConfinement({ home: homedir(), proxyUrl: (await egressProxy()).url })(command);
}
