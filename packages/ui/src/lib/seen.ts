import { useCallback, useSyncExternalStore } from "react";

/*
 * What the user has already understood (ADR 054): a help window, once its
 * « Got it » is pressed, does not come back. Kept in this window's local
 * storage, like the language: it never leaves the Mac, and a storage that
 * cannot be read only shows the help again.
 */

const KEY = "sondine.seen";
const listeners = new Set<() => void>();

function read(): ReadonlySet<string> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw === null || raw === undefined ? [] : JSON.parse(raw);
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function write(ids: ReadonlySet<string>): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify([...ids]));
  } catch {
    // Not kept: the help shows again next time.
  }
  for (const listener of listeners) listener();
}

let snapshot = read();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Marks a help as understood. */
export function markSeen(id: string): void {
  if (snapshot.has(id)) return;
  snapshot = new Set([...snapshot, id]);
  write(snapshot);
}

/** Shows every help again (Settings, « Show the help again »). */
export function resetSeen(): void {
  snapshot = new Set();
  write(snapshot);
}

/** Whether a help was understood, and the way to say it was. */
export function useSeen(id: string): readonly [seen: boolean, markSeen: () => void] {
  const has = () => snapshot.has(id);
  const seen = useSyncExternalStore(subscribe, has, has);
  return [seen, useCallback(() => markSeen(id), [id])];
}
