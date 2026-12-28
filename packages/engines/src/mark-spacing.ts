import type { AsrResult, AsrSegment, AsrToken } from "./contract.ts";

// A space after a mark DiCoW wrote against the next word (« jeudi,on »,
// « client.Televan »): its tokenizer has the word without its leading space
// (` jeudi` `,` `on`), so the worker joins them into one word, and the
// capitals and punctuation keep it, as no letter changes. About 0.5 % of a
// transcript's lines, on the Mac and the Cloud alike (2026-12-28). One rule
// here for both engines, on the words they return; nothing else changes.
//
// Only a space is added, and only where it is sure:
// - after `,` or `;` between two letters;
// - after `.`, `!`, `?` or `…` when two lowercase letters or more come
//   before it and a capital then a lowercase letter (or an apostrophe and a
//   letter) after it (« général.Il », « honteuse.L'Union »),
//   so « U.S. », « e.g. », « sondine.app », « README.md », « Node.js » stay;
// - letters of a script written with spaces and capitals only (Latin, Greek,
//   Cyrillic): never Japanese or Chinese, never a digit (« 3,5 », « 10.30 »);
// - never in a word holding `@`, `/`, `:`, `\`, `=`, `_`, `#`, `+` or `www.`
//   (e-mail addresses, URLs, times, « :) »), nor after `.` in a word with
//   another `.` and a letter after the cut.
// A word cut in two shares its time by the pieces' lengths in characters, as
// the worker shares a token that holds several words; its first piece starts
// and its last ends where the word did.

const LETTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const isLetter = (character: string | undefined) =>
  character !== undefined && LETTER.test(character) && /\p{L}/u.test(character);
const isLower = (character: string | undefined) =>
  isLetter(character) &&
  character === character?.toLowerCase() &&
  character !== character?.toUpperCase();
const isUpper = (character: string | undefined) =>
  isLetter(character) &&
  character === character?.toUpperCase() &&
  character !== character?.toLowerCase();

const NEVER = /[@/:\\=_#+]|www\./iu;
const BETWEEN_LETTERS = new Set([",", ";"]);
const BEFORE_A_CAPITAL = new Set([".", "!", "?", "…"]);
const APOSTROPHES = new Set(["'", "’"]);

/** A `.` from `from` on with a letter after it: a name with dots (« sondine.Example.com »). */
const dotBeforeLetter = (characters: readonly string[], from: number) =>
  characters.some((character, j) => j >= from && character === "." && isLetter(characters[j + 1]));

/** Where a space goes in `word` (no space in it): after each index returned. */
export function markGaps(word: string): number[] {
  if (NEVER.test(word)) return [];
  const characters = [...word];
  const gaps: number[] = [];
  for (let i = 1; i < characters.length - 1; i++) {
    const mark = characters[i] ?? "";
    const before = characters[i - 1];
    const after = characters[i + 1];
    if (BETWEEN_LETTERS.has(mark)) {
      if (isLetter(before) && isLetter(after)) gaps.push(i);
    } else if (BEFORE_A_CAPITAL.has(mark)) {
      if (
        isLower(before) &&
        isLower(characters[i - 2]) &&
        isUpper(after) &&
        (isLower(characters[i + 2]) ||
          (APOSTROPHES.has(characters[i + 2] ?? "") && isLetter(characters[i + 3]))) &&
        !(mark === "." && dotBeforeLetter(characters, i + 1))
      ) {
        gaps.push(i);
      }
    }
  }
  return gaps;
}

/** `word` in pieces, cut after each gap, as code points. */
function cut(word: string, gaps: readonly number[]): string[] {
  const characters = [...word];
  const pieces: string[] = [];
  let from = 0;
  for (const gap of gaps) {
    pieces.push(characters.slice(from, gap + 1).join(""));
    from = gap + 1;
  }
  pieces.push(characters.slice(from).join(""));
  return pieces;
}

const millis = (seconds: number) => Math.round(seconds * 1000) / 1000;

/** One timed word as several, its time shared by the pieces' lengths. */
function cutToken(token: AsrToken, pieces: readonly string[], lead: string): AsrToken[] {
  const total = pieces.reduce((sum, piece) => sum + [...piece].length, 0);
  const span = token.endSec - token.startSec;
  let done = 0;
  let start = token.startSec;
  return pieces.map((piece, k) => {
    done += [...piece].length;
    const end =
      k === pieces.length - 1 ? token.endSec : millis(token.startSec + (span * done) / total);
    const piecesToken = {
      startSec: start,
      endSec: Math.max(start, end),
      text: (k === 0 ? lead : " ") + piece,
    };
    start = piecesToken.endSec;
    return piecesToken;
  });
}

/** The segment with its spaces, or itself when it has none to add or its words are not its timed words. */
function spacedSegment(segment: AsrSegment): { segment: AsrSegment; added: number } {
  if (segment.tokens.length === 0) return { segment, added: 0 };
  const words = [...segment.text.matchAll(/\S+/gu)];
  if (
    words.length !== segment.tokens.length ||
    words.some((word, k) => word[0] !== segment.tokens[k]?.text.trim())
  ) {
    return { segment, added: 0 };
  }
  let added = 0;
  let text = "";
  let at = 0;
  const tokens: AsrToken[] = [];
  segment.tokens.forEach((token, k) => {
    const word = words[k];
    const gaps = word === undefined ? [] : markGaps(word[0]);
    if (word === undefined || gaps.length === 0) {
      tokens.push(token);
      return;
    }
    const pieces = cut(word[0], gaps);
    added += gaps.length;
    text += segment.text.slice(at, word.index) + pieces.join(" ");
    at = word.index + word[0].length;
    tokens.push(...cutToken(token, pieces, /^\s*/u.exec(token.text)?.[0] ?? ""));
  });
  if (added === 0) return { segment, added: 0 };
  text += segment.text.slice(at);
  return { segment: { ...segment, text, tokens }, added };
}

/**
 * The result with a space after each mark glued to the next word, and how
 * many were added; the same object when none was.
 */
export function spaceAfterMarks(result: AsrResult): { result: AsrResult; added: number } {
  const spaced = result.segments.map(spacedSegment);
  const added = spaced.reduce((sum, each) => sum + each.added, 0);
  if (added === 0) return { result, added: 0 };
  const before = result.segments.map((segment) => segment.text);
  // The segments' texts made the whole text joined as they were; so they do again.
  const joiner =
    before.join("") === result.text ? "" : before.join(" ") === result.text ? " " : null;
  if (joiner === null) return { result, added: 0 };
  const segments = spaced.map((each) => each.segment);
  return {
    result: { ...result, segments, text: segments.map((segment) => segment.text).join(joiner) },
    added,
  };
}
