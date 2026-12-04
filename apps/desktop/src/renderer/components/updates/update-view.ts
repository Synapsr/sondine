import type { UpdateBlock, UpdateProblem, UpdatesStatus, UpdateWait } from "@sondine/api";
import { clock } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";

// What Settings says of updates (ADR 045), in one line.

const waitText: Record<UpdateWait, (version: string) => string> = {
  call: (version) => m.update_wait_call({ version }),
  dictation: (version) => m.update_wait_dictation({ version }),
  conversation: (version) => m.update_wait_conversation({ version }),
  transcription: (version) => m.update_wait_transcription({ version }),
  sync: (version) => m.update_wait_sync({ version }),
  task: (version) => m.update_wait_task({ version }),
  "in-use": (version) => m.update_wait_in_use({ version }),
};

const problemText: Record<UpdateProblem, () => string> = {
  network: () => m.update_problem_network(),
  refused: () => m.update_problem_refused(),
  bad_response: () => m.update_problem_bad_response(),
  disk_full: () => m.update_problem_disk_full(),
  corrupt: () => m.update_problem_corrupt(),
  signature: () => m.update_problem_signature(),
  notarization: () => m.update_problem_notarization(),
  macos: () => m.update_problem_macos(),
  version: () => m.update_problem_version(),
  install: () => m.update_problem_install(),
};

const blockText: Record<UpdateBlock, () => string> = {
  move: () => m.update_blocked_move(),
  "test-copy": () => m.update_blocked_test_copy(),
  unreleased: () => m.update_blocked_unreleased(),
  development: () => m.update_blocked_development(),
};

export interface UpdateView {
  /** The whole state, in a sentence (the reason a ready version waits, when one does). */
  readonly state: string;
  /** The state in a few words, under the version in Settings (Téo, 2026-12-02: the minimum). */
  readonly short: string | null;
  /** The last check or install failed; null when nothing did. */
  readonly problem: string | null;
  /** Why this app does not update itself; said once the user wants it to, or a version is found. */
  readonly blocked: string | null;
  /**
   * « Mettre à jour et redémarrer » (ADR 045 amended): a version found, not
   * asked for yet, that this app can install; a click is the yes for it.
   */
  readonly updatable: boolean;
}

export function updateView(updates: UpdatesStatus): UpdateView {
  return {
    state: stateText(updates),
    short: shortText(updates),
    problem: updates.problem === null ? null : problemText[updates.problem](),
    blocked:
      updates.blocked === null || (updates.automatic === false && updates.available === null)
        ? null
        : blockText[updates.blocked](),
    updatable:
      updates.available !== null &&
      updates.blocked === null &&
      !updates.requested &&
      (updates.phase === "idle" || updates.phase === "ready"),
  };
}

function stateText(updates: UpdatesStatus): string {
  const version = updates.available?.version;
  if (version === undefined) {
    return updates.checkedAtMs !== null && updates.problem === null
      ? m.settings_updates_current({
          version: updates.current,
          time: clock(updates.checkedAtMs),
        })
      : m.settings_updates_version({ version: updates.current });
  }
  switch (updates.phase) {
    case "downloading":
      return m.update_downloading({
        version,
        percent: String(Math.floor((updates.progress ?? 0) * 100)),
      });
    case "verifying":
      return m.update_verifying({ version });
    case "installing":
      return m.update_installing({ version });
    case "ready": {
      const wait = updates.waitingFor[0];
      return wait === undefined ? m.update_ready({ version }) : waitText[wait](version);
    }
    case "idle":
      // Asked for, before its download starts (a network to wait for, a call).
      return updates.requested
        ? m.update_preparing({ version })
        : m.settings_updates_available({ version });
    case "checking":
      return m.settings_updates_available({ version });
  }
}

function shortText(updates: UpdatesStatus): string | null {
  const version = updates.available?.version;
  if (version === undefined) {
    return updates.checkedAtMs !== null && updates.problem === null
      ? m.settings_updates_uptodate()
      : null;
  }
  switch (updates.phase) {
    case "downloading":
      return m.settings_updates_short_downloading({
        version,
        percent: String(Math.floor((updates.progress ?? 0) * 100)),
      });
    case "verifying":
      return m.update_verifying({ version });
    case "installing":
      return m.settings_updates_short_installing({ version });
    case "ready":
      return m.settings_updates_short_ready({ version });
    case "idle":
      return updates.requested
        ? m.update_preparing({ version })
        : m.settings_updates_short_available({ version });
    case "checking":
      return m.settings_updates_short_available({ version });
  }
}

/**
 * The one question (ADR 045): not answered yet, where a yes would do
 * something; in the first run seen again (`again`), answered or not.
 */
export const asksForUpdates = (updates: UpdatesStatus | undefined, again = false): boolean =>
  updates !== undefined && (again || updates.automatic === null) && updates.blocked === null;

/** What the sidebar's card of a ready version offers (Téo, 2026-12-04). */
export type ReadyRestart =
  /** « Redémarrer »: installs now, without waiting for an idle Mac. */
  | { readonly kind: "restart" }
  /** Something the button does not skip goes on: the card's line says so, and the button still asks. */
  | { readonly kind: "after"; readonly wait: UpdateWait }
  /** Asked for: it waits for that, and only that. */
  | { readonly kind: "waiting"; readonly wait: UpdateWait }
  /** Asked for, nothing in the way: Sondine is restarting. */
  | { readonly kind: "restarting" };

export interface ReadyCard {
  readonly version: string;
  readonly restart: ReadyRestart;
}

/**
 * The card of a version downloaded and checked: shown while it waits and while
 * it installs, until the user closes it for this version. « Redémarrer » lifts
 * the wait for an idle Mac alone (`in-use`); what else holds the install,
 * the card's line names.
 */
export function readyCard(updates: UpdatesStatus | undefined): ReadyCard | null {
  const version = updates?.available?.version;
  if (updates === undefined || version === undefined || updates.closedReady === version)
    return null;
  if (updates.phase === "installing") return { version, restart: { kind: "restarting" } };
  if (updates.phase !== "ready") return null;
  const wait = updates.waitingFor.find((holding) => holding !== "in-use");
  if (wait !== undefined)
    return { version, restart: { kind: updates.requested ? "waiting" : "after", wait } };
  return { version, restart: { kind: updates.requested ? "restarting" : "restart" } };
}

const afterText: Record<Exclude<UpdateWait, "in-use">, () => string> = {
  call: () => m.update_after_call(),
  dictation: () => m.update_after_dictation(),
  conversation: () => m.update_after_conversation(),
  transcription: () => m.update_after_transcription(),
  sync: () => m.update_after_sync(),
  task: () => m.update_after_task(),
};

/** The card's line: when it installs, or what it waits for. */
export function readyText(restart: ReadyRestart): string {
  if (restart.kind !== "after" && restart.kind !== "waiting") return m.update_ready_when();
  if (restart.wait === "in-use") return m.update_ready_when();
  const after = afterText[restart.wait]();
  // Before the click, the idle Mac is still waited for too; after it, only what is named.
  return restart.kind === "after"
    ? m.update_ready_after_idle({ after })
    : m.update_ready_after({ after });
}

/** The button's words, short whatever holds it (the reason is on the line above). */
export function restartText(restart: ReadyRestart): string {
  return restart.kind === "waiting" ? m.update_ready_restarting() : m.update_ready_restart();
}
