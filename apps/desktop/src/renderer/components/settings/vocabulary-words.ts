// The words of Settings ▸ Vocabulaire's field and of an imported file
// (vocabulary-section.tsx).

/** Words typed or read: one a line or between commas; « mot, note » on a line of a file. */
export function parseWords(
  text: string,
  fromFile: boolean,
): { word: string; note: string | null }[] {
  const lines = fromFile ? text.split(/\r?\n/u) : text.split(/[,\n]/u);
  return lines.flatMap((line) => {
    const [word = "", ...rest] = fromFile ? line.split(",") : [line];
    const note = rest.join(",").trim();
    return word.trim() === ""
      ? []
      : [{ word: word.trim().slice(0, 60), note: note === "" ? null : note.slice(0, 200) }];
  });
}
