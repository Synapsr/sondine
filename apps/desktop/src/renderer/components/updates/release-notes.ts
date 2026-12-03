// A version's section of CHANGELOG.md (RELEASE_NOTES), read in the shape of
// the site's changelog (sondine.app/changelog): the version's name, its
// summary, then its changes by kind (« New », « Improved », « Fixed »), each
// with its title and words.

export interface ReleaseChange {
  /** A `####` heading; null for words under the kind's heading alone. */
  readonly title: string | null;
  /** Its words, in the CHANGELOG's small Markdown (AnswerText shows it). */
  readonly text: string;
}

export interface ReleaseGroup {
  /** The `###` heading, as the CHANGELOG writes it. */
  readonly title: string;
  readonly changes: readonly ReleaseChange[];
}

export interface ReleaseNotes {
  /** The version's name, when its summary opens with one: « Say it: … ». */
  readonly title: string | null;
  readonly summary: string | null;
  readonly groups: readonly ReleaseGroup[];
}

/** A name is a few words before the summary's first colon, as the site's titles are. */
const NAMED = /^([^:.]{1,40}):\s+(\S[\s\S]*)$/u;
const NAME_WORDS = 4;

function named(summary: string): { title: string | null; summary: string } {
  const match = NAMED.exec(summary);
  const [, title = "", rest = ""] = match ?? [];
  if (match === null || title.trim().split(/\s+/u).length > NAME_WORDS) {
    return { title: null, summary };
  }
  return { title: title.trim(), summary: rest.charAt(0).toUpperCase() + rest.slice(1) };
}

export function readReleaseNotes(markdown: string): ReleaseNotes {
  const intro: string[] = [];
  const groups: { title: string; changes: { title: string | null; lines: string[] }[] }[] = [];
  for (const line of markdown.split("\n")) {
    const group = /^###\s+(.+)$/u.exec(line);
    const change = /^####\s+(.+)$/u.exec(line);
    const current = groups.at(-1);
    if (group !== null) groups.push({ title: (group[1] ?? "").trim(), changes: [] });
    else if (change !== null && current !== undefined)
      current.changes.push({ title: (change[1] ?? "").trim(), lines: [] });
    else if (current === undefined) intro.push(line);
    else {
      const last = current.changes.at(-1);
      if (last !== undefined) last.lines.push(line);
      else if (line.trim() !== "") current.changes.push({ title: null, lines: [line] });
    }
  }
  const lead =
    intro
      .join("\n")
      .trim()
      .split(/\n\s*\n/u)[0]
      ?.replace(/\s*\n\s*/gu, " ") ?? "";
  const { title, summary } = lead === "" ? { title: null, summary: "" } : named(lead);
  return {
    title,
    summary: summary === "" ? null : summary,
    groups: groups
      .map((group) => ({
        title: group.title,
        changes: group.changes
          .map((change) => ({ title: change.title, text: change.lines.join("\n").trim() }))
          .filter((change) => change.title !== null || change.text !== ""),
      }))
      .filter((group) => group.changes.length > 0),
  };
}
