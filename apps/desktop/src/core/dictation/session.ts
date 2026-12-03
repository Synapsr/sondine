import { DICTATION_MAX_SECONDS } from "@sondine/protocol";
import type { AsrEngine } from "@sondine/engines";
import { hasSpeech, joinPieces, pieceEnd, PIECE_MIN_MS, SAMPLE_RATE } from "./pieces";

// One dictation while it is said and at its release (ADR 056): the audio the
// helper writes is read as it grows; each piece that ended at a pause is
// transcribed once, the piece being said again every `PARTIAL_EVERY_MS`, for
// the indicator only. At the release the whole dictation is transcribed in one
// pass: on Téo's dictations the pieces disagreed twice as often with Hex's
// text (bench/results/dictation-hex-2026-12-02.md). Past `WHOLE_MAX_MS` the
// pieces are kept and only what follows the last one is transcribed.

/** How often the piece being said is transcribed again. */
export const PARTIAL_EVERY_MS = 600;
/** A piece being said shorter than this is not worth a request. */
const PARTIAL_MIN_MS = 500;
/** What is left at the release shorter than this is silence after the last piece. */
const TAIL_MIN_MS = 120;
/** Up to this long, the release transcribes the whole dictation at once. */
export const WHOLE_MAX_MS = 60_000;
/** The audio a language is guessed from, at most. */
const GUESS_MAX_MS = 8_000;
/**
 * The longest dictation: the helper's one limit (DICTATION_MAX_SECONDS, then
 * it stops the dictation itself, reason `limit`), and a second for its tail.
 */
export const DICTATION_MAX_MS = DICTATION_MAX_SECONDS * 1_000 + 1_000;

export interface SessionDeps {
  readonly engine: AsrEngine;
  /** A language tag; undefined lets the engine find it. */
  readonly language: string | undefined;
  /**
   * For an engine that cannot find the language itself, with « Automatique »:
   * the language of the samples heard so far, or undefined while it cannot tell.
   */
  readonly guessLanguage?: (samples: Int16Array) => Promise<string | undefined>;
  /** The samples [from, to) of the dictation's file. */
  readonly read: (from: number, to: number) => Promise<Int16Array>;
  /** The text so far: the pieces kept and the piece being said. */
  readonly onLive: (text: string) => void;
  readonly now?: () => number;
  /** `WHOLE_MAX_MS` unless a test says otherwise. */
  readonly wholeMaxMs?: number;
}

export interface SessionResult {
  readonly text: string;
  /** From the release to the text. */
  readonly releaseToTextMs: number;
  readonly pieces: number;
  readonly audioMs: number;
}

export class DictationSession {
  #samples = new Int16Array(SAMPLE_RATE * 30);
  #known = 0;
  #read = 0;
  #committedEnd = 0;
  readonly #committed: string[] = [];
  #partial = "";
  #lastPartialAtMs = -Infinity;
  #working: Promise<void> | null = null;
  #partialAbort: AbortController | null = null;
  #requests = 0;
  /** What `guessLanguage` found, once it found it. */
  #guessed: string | undefined;
  /** The last read found new samples. */
  #grew = false;
  #state: "recording" | "finishing" | "done" | "cancelled" = "recording";
  readonly #now: () => number;

  readonly id: string;
  readonly #deps: SessionDeps;

  constructor(id: string, deps: SessionDeps) {
    this.id = id;
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** The helper wrote this many samples so far. */
  progress(samples: number): void {
    if (this.#state !== "recording") return;
    this.#known = Math.min(Math.max(this.#known, samples), (DICTATION_MAX_MS * SAMPLE_RATE) / 1000);
    this.#pump();
  }

  /** The text so far. */
  live(): string {
    return joinPieces([...this.#committed, this.#partial]);
  }

  /** The dictation ended with this many samples: its text. */
  async finish(samples: number): Promise<SessionResult> {
    if (this.#state !== "recording") throw new Error(`dictation ${this.id} is ${this.#state}`);
    const releasedAt = this.#now();
    this.#state = "finishing";
    this.#known = Math.min(Math.max(this.#known, samples), (DICTATION_MAX_MS * SAMPLE_RATE) / 1000);
    // A piece being said is said again in full below.
    this.#partialAbort?.abort();
    await this.#working?.catch(() => undefined);
    await this.#readUpTo(this.#known);
    // What the file holds: the helper may have said more than it wrote.
    const end = this.#read;
    if (end <= ((this.#deps.wholeMaxMs ?? WHOLE_MAX_MS) * SAMPLE_RATE) / 1000) {
      this.#committed.length = 0;
      if (end >= (TAIL_MIN_MS * SAMPLE_RATE) / 1000) {
        this.#committed.push(await this.#transcribe(0, end));
      }
    } else {
      // Pieces that ended meanwhile, then the rest unless it is silence.
      for (;;) {
        const cut = pieceEnd(this.#samples, this.#committedEnd, end);
        if (cut === null || cut <= this.#committedEnd) break;
        await this.#commit(cut);
      }
      if (
        end - this.#committedEnd >= (TAIL_MIN_MS * SAMPLE_RATE) / 1000 &&
        hasSpeech(this.#samples, this.#committedEnd, end)
      ) {
        this.#committed.push(await this.#transcribe(this.#committedEnd, end));
      }
    }
    this.#state = "done";
    return {
      text: joinPieces(this.#committed),
      releaseToTextMs: Math.max(0, this.#now() - releasedAt),
      pieces: this.#committed.length,
      audioMs: Math.round((end * 1000) / SAMPLE_RATE),
    };
  }

  cancel(): void {
    this.#state = "cancelled";
    this.#partialAbort?.abort();
  }

  #pump(): void {
    if (this.#working !== null || this.#state !== "recording") return;
    this.#working = this.#step()
      .catch(() => undefined)
      .finally(() => {
        this.#working = null;
        // More audio may have come while it worked.
        if (this.#state === "recording" && this.#known > this.#read && this.#grew) this.#pump();
      });
  }

  async #step(): Promise<void> {
    await this.#readUpTo(this.#known);
    if (this.#state !== "recording") return;
    const known = this.#read;
    const minPiece = (PIECE_MIN_MS * SAMPLE_RATE) / 1000;
    if (known - this.#committedEnd >= minPiece) {
      const end = pieceEnd(this.#samples, this.#committedEnd, known);
      if (end !== null && end > this.#committedEnd) {
        await this.#commit(end);
        this.#deps.onLive(this.live());
        return;
      }
    }
    const open = known - this.#committedEnd;
    if (
      open >= (PARTIAL_MIN_MS * SAMPLE_RATE) / 1000 &&
      this.#now() - this.#lastPartialAtMs >= PARTIAL_EVERY_MS
    ) {
      this.#lastPartialAtMs = this.#now();
      const abort = new AbortController();
      this.#partialAbort = abort;
      try {
        this.#partial = await this.#transcribe(this.#committedEnd, known, abort.signal);
        if (this.#state === "recording") this.#deps.onLive(this.live());
      } finally {
        this.#partialAbort = null;
      }
    }
  }

  async #commit(end: number): Promise<void> {
    const text = await this.#transcribe(this.#committedEnd, end);
    this.#committed.push(text);
    this.#committedEnd = end;
    this.#partial = "";
  }

  async #transcribe(from: number, to: number, signal?: AbortSignal): Promise<string> {
    const language = this.#deps.language ?? (await this.#guess(to));
    this.#requests += 1;
    const result = await this.#deps.engine.transcribe(
      {
        id: `${this.id}-${this.#requests}`,
        samples: this.#samples.slice(from, to),
        sampleRate: SAMPLE_RATE,
        ...(language === undefined ? {} : { language }),
        speakers: false,
        timestamps: false,
      },
      signal === undefined ? {} : { signal },
    );
    return result.text;
  }

  /** The guessed language, asked again with more audio until it is found. */
  async #guess(to: number): Promise<string | undefined> {
    const guess = this.#deps.guessLanguage;
    if (this.#guessed !== undefined || guess === undefined) return this.#guessed;
    // The first seconds say the language: no need to hear more.
    const heard = this.#samples.slice(0, Math.min(to, GUESS_MAX_MS * (SAMPLE_RATE / 1000)));
    this.#guessed = await guess(heard).catch(() => undefined);
    return this.#guessed;
  }

  async #readUpTo(to: number): Promise<void> {
    this.#grew = false;
    if (to <= this.#read) return;
    const chunk = await this.#deps.read(this.#read, to);
    this.#grew = chunk.length > 0;
    if (this.#read + chunk.length > this.#samples.length) {
      const grown = new Int16Array(Math.max(this.#samples.length * 2, this.#read + chunk.length));
      grown.set(this.#samples.subarray(0, this.#read));
      this.#samples = grown;
    }
    this.#samples.set(chunk, this.#read);
    this.#read += chunk.length;
  }
}
