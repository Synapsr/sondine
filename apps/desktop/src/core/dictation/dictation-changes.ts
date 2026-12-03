// The windows read the dictations' history again only when it changed (ADR
// 056): after an episode pass and after a transcript is published, core reads
// the history's revision once and, when it moved, grows `Status.dictations`.
// No timer: nothing runs while nothing is dictated.

/** What runs after each pass or publication: `bump` only when `read` gives a new revision. */
export function dictationChanges(read: () => string, bump: () => void): () => void {
  let seen = read();
  return () => {
    const next = read();
    if (next === seen) return;
    seen = next;
    bump();
  };
}
