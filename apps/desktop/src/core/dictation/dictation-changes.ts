// The windows read the dictations' history again only when it changed (ADR
// 056): what a pass, a publication or a transcript edit touched is checked by
// its episodes' keys, and when one of them is a dictation, `Status.dictations`
// grows. An undo or a redo grows it too: it may give a dictation its text
// back. No timer, and never a scan of the whole history.

export interface DictationNotes {
  /** These episodes changed: a window reads the history again if one is a dictation. */
  touched(episodeIds: readonly number[]): void;
  /** Something changed that may be a dictation's (an undo, a pass that deleted episodes). */
  maybe(): void;
}

export function dictationNotes(
  touches: (episodeIds: readonly number[]) => boolean,
  bump: () => void,
): DictationNotes {
  return {
    touched: (episodeIds) => {
      if (touches(episodeIds)) bump();
    },
    maybe: bump,
  };
}
