import { DICTATION_MAX_SECONDS } from "@sondine/protocol";
import type { AsrEngine } from "@sondine/engines";
import { hasSound, hasSpeech, joinPieces, pieceEnd, PIECE_MIN_MS, SAMPLE_RATE } from "./pieces";

// One dictation while it is said and at its release (ADR 056): the audio the
// helper writes is read as it grows; each piece that ended at a pause is
// transcribed once, the piece being said again every `PARTIAL_EVERY_MS`, for
// the indicator only. At the release the whole dictation is transcribed in one
// pass: on Téo's dictations the pieces disagreed twice as often with Hex's
// text (bench/results/dictation-hex-2026-12-02.md). Past `WHOLE_MAX_MS` the
// pieces are kept and only what follows the last one is transcribed.
//
// That pass starts at the release, on what the helper wrote by then, while
// it records its tail (200 to 600 ms), unless the voice is still going in its
// last 100 ms. When the tail holds no sound at all, that text goes; otherwise
// the pass starts again on the whole dictation, so a word said after the
// release is never lost.

/** How often the piece being said is transcribed again. */
export const PARTIAL_EVERY_MS = 600;
/** A piece being said shorter than this is not worth a request. */
const PARTIAL_MIN_MS = 500;
/** What is left at the release shorter than this is silence after the last piece. */
const TAIL_MIN_MS = 120;
/** Sound in this many samples before the release (100 ms): the voice goes on into the tail. */
const STILL_SPEAKING = SAMPLE_RATE / 10;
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
  /**
   * The release's pass starts at the release (on engines measured for it:
   * Parakeet). Otherwise it waits for the tail, as before.
   */
  readonly early?: boolean;
}

export interface SessionResult {
  readonly text: string;
  /** From the release to the text. */
  readonly releaseToTextMs: number;
  readonly pieces: number;
  readonly audioMs: number;
  /** The text is the pass started at the release: the tail held no sound. */
  readonly early: boolean;
  /**
   * The artifact of the engine that gave the last answer, as its manifest
   * said then; null when none came. Parakeet's shared worker may change model
   * under its handles (ADR 019), so it can differ from the one asked for.
   */
  readonly answeredBy: string | null;
}

/** A language found for a pass, undefined when none was. */
interface Language {
  readonly value: string | undefined;
}

/** The pass started at the release: on the samples [0, end). */
interface EarlyPass {
  readonly end: number;
  readonly abort: AbortController;
  /** Its text; null when it failed or was stopped. */
  readonly text: Promise<string | null>;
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
  #answeredBy: string | null = null;
  #state: "recording" | "released" | "finishing" | "done" | "cancelled" = "recording";
  /** Set at the release, once what was written by then is read. */
  #early: Promise<EarlyPass | null> | null = null;
  #releasedAt: number | null = null;
  /** Aborts every request of the session at a cancel. */
  readonly #cancel = new AbortController();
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

  /**
   * The key came up: the helper records its tail. The whole dictation heard
   * so far starts transcribing now; `finish` keeps that text when the tail
   * held no sound.
   */
  release(): void {
    if (this.#state !== "recording" || this.#releasedAt !== null) return;
    this.#releasedAt = this.#now();
    if (this.#deps.early !== true) return;
    // Still speaking in what was read last: the tail will hold the word's end,
    // and the pass would start again anyway. Nothing changes: the piece being
    // said goes on being transcribed during the tail, as before.
    const read = this.#read;
    if (hasSound(this.#samples, Math.max(0, read - STILL_SPEAKING), read)) return;
    this.#state = "released";
    // A piece being said is said again in full by the pass.
    this.#partialAbort?.abort();
    // A read that fails leaves no early pass: the release's pass then waits, as before.
    this.#early = this.#startEarly().catch(() => null);
  }

  async #startEarly(): Promise<EarlyPass | null> {
    await this.#working?.catch(() => undefined);
    await this.#readUpTo(this.#known);
    const end = this.#read;
    // Within a second of the longest whole pass, the tail would most likely take it past it.
    if (
      this.#state === "cancelled" ||
      end > this.#wholeMax() - SAMPLE_RATE ||
      end < this.#tailMin() ||
      !hasSpeech(this.#samples, 0, end)
    ) {
      return null;
    }
    // Still speaking at the release: the tail will hold the word's end, and the
    // pass would start again anyway; it waits for the whole dictation.
    if (hasSound(this.#samples, Math.max(0, end - STILL_SPEAKING), end)) return null;
    const abort = new AbortController();
    // A language guessed on it is not kept: the pass may start again on more.
    const text = this.#transcribe(
      0,
      end,
      AbortSignal.any([abort.signal, this.#cancel.signal]),
      true,
    ).catch(() => null);
    return { end, abort, text };
  }

  /** The dictation ended with this many samples: its text. */
  async finish(samples: number): Promise<SessionResult> {
    if (this.#state !== "recording" && this.#state !== "released") {
      throw new Error(`dictation ${this.id} is ${this.#state}`);
    }
    const releasedAt = this.#releasedAt ?? this.#now();
    this.#state = "finishing";
    this.#known = Math.min(Math.max(this.#known, samples), (DICTATION_MAX_MS * SAMPLE_RATE) / 1000);
    // A piece being said is said again in full below.
    this.#partialAbort?.abort();
    const early = await this.#early;
    await this.#working?.catch(() => undefined);
    await this.#readUpTo(this.#known);
    this.#stopIfCancelled();
    // What the file holds: the helper may have said more than it wrote.
    const end = this.#read;
    const signal = this.#cancel.signal;
    if (early !== null) {
      if (end <= this.#wholeMax() && !hasSound(this.#samples, early.end, end)) {
        const text = await early.text;
        this.#stopIfCancelled();
        if (text !== null && text.trim() !== "") {
          this.#committed.length = 0;
          this.#committed.push(text);
          return this.#done(releasedAt, end, true);
        }
        // No words: the pass below, the early one being over.
      } else {
        // A word went on after the release, or the tail took the dictation
        // past its longest whole pass: the pass starts again. Its language
        // found once, its first request is asked before the early one stops,
        // so it keeps the dictation's turn on the shared worker.
        const language = { value: this.#deps.language ?? (await this.#guess(end)) };
        const again = this.#finalPass(end, signal, language);
        early.abort.abort();
        // Both watched at once: a cancel rejects the pass again at once, while the
        // early one may take a while to stop.
        await Promise.all([early.text, again]);
        this.#stopIfCancelled();
        return this.#done(releasedAt, end, false);
      }
    }
    await this.#finalPass(end, signal);
    this.#stopIfCancelled();
    return this.#done(releasedAt, end, false);
  }

  /**
   * The dictation's text from its samples [0, end): one pass up to the
   * longest whole one, else the pieces that ended meanwhile and the rest
   * unless it is silence. Its first request is asked before it first waits.
   */
  async #finalPass(end: number, signal: AbortSignal, language?: Language): Promise<void> {
    if (end <= this.#wholeMax()) {
      this.#committed.length = 0;
      // Silence gives no text, never a model's guess at words (Cohere
      // Transcribe 2 Nano writes a sentence on 3 s of it).
      if (end >= this.#tailMin() && hasSpeech(this.#samples, 0, end)) {
        this.#committed.push(await this.#transcribe(0, end, signal, false, language));
      }
      return;
    }
    for (;;) {
      const cut = pieceEnd(this.#samples, this.#committedEnd, end);
      if (cut === null || cut <= this.#committedEnd) break;
      await this.#commit(cut, signal, language);
    }
    if (
      end - this.#committedEnd >= (TAIL_MIN_MS * SAMPLE_RATE) / 1000 &&
      hasSpeech(this.#samples, this.#committedEnd, end)
    ) {
      this.#committed.push(
        await this.#transcribe(this.#committedEnd, end, signal, false, language),
      );
    }
  }

  #done(releasedAt: number, end: number, early: boolean): SessionResult {
    this.#state = "done";
    return {
      text: joinPieces(this.#committed),
      releaseToTextMs: Math.max(0, this.#now() - releasedAt),
      pieces: this.#committed.length,
      audioMs: Math.round((end * 1000) / SAMPLE_RATE),
      early,
      answeredBy: this.#answeredBy,
    };
  }

  #wholeMax(): number {
    return ((this.#deps.wholeMaxMs ?? WHOLE_MAX_MS) * SAMPLE_RATE) / 1000;
  }

  #tailMin(): number {
    return (TAIL_MIN_MS * SAMPLE_RATE) / 1000;
  }

  /** A cancel came while the text was being made: nothing goes out. */
  #stopIfCancelled(): void {
    if (this.#cancel.signal.aborted) throw new Error(`dictation ${this.id} is cancelled`);
  }

  cancel(): void {
    this.#state = "cancelled";
    this.#partialAbort?.abort();
    this.#cancel.abort();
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
      this.#now() - this.#lastPartialAtMs >= PARTIAL_EVERY_MS &&
      hasSpeech(this.#samples, this.#committedEnd, known)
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

  async #commit(end: number, signal?: AbortSignal, language?: Language): Promise<void> {
    const text = await this.#transcribe(this.#committedEnd, end, signal, false, language);
    this.#committed.push(text);
    this.#committedEnd = end;
    this.#partial = "";
  }

  async #transcribe(
    from: number,
    to: number,
    signal?: AbortSignal,
    speculative = false,
    /** Found already (undefined too): asked without waiting, so it keeps its turn. */
    known?: Language,
  ): Promise<string> {
    const language =
      known !== undefined
        ? known.value
        : (this.#deps.language ?? (await this.#guess(to, speculative)));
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
    // Read at once: a shared worker changes model only once the one that answered has exited.
    this.#answeredBy = this.#deps.engine.manifest.artifacts[0]?.artifactId ?? null;
    return result.text;
  }

  /**
   * The guessed language, asked again with more audio until it is found;
   * `speculative`: found for a pass that may be dropped, so not kept.
   */
  async #guess(to: number, speculative = false): Promise<string | undefined> {
    const guess = this.#deps.guessLanguage;
    if (this.#guessed !== undefined || guess === undefined) return this.#guessed;
    // The first seconds say the language: no need to hear more.
    const heard = this.#samples.slice(0, Math.min(to, GUESS_MAX_MS * (SAMPLE_RATE / 1000)));
    const guessed = await guess(heard).catch(() => undefined);
    if (!speculative) this.#guessed = guessed;
    return guessed;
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
