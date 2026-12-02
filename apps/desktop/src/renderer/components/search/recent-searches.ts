// The last words searched (Téo, 2026-12-02), offered again before typing:
// kept in this window's storage only, on this Mac, never sent anywhere, and
// cleared in one click. Storage may be missing (a private window): then
// nothing is kept and the search still works.

const KEY = "sondine.search.recent";
const KEPT = 6;

export function recentSearches(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((each): each is string => typeof each === "string").slice(0, KEPT)
      : [];
  } catch {
    return [];
  }
}

/** Puts a search first, once; the oldest goes past `KEPT`. */
export function rememberSearch(text: string): void {
  const words = text.trim();
  if (words.length < 2) return;
  const folded = words.toLocaleLowerCase();
  const next = [
    words,
    ...recentSearches().filter((each) => each.toLocaleLowerCase() !== folded),
  ].slice(0, KEPT);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Nowhere to keep it: the next visit starts empty.
  }
}

export function forgetSearches(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}
