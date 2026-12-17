import type { ContextAnnotation } from "@sondine/api";
import type { AnnotationRow } from "@sondine/db";
import { z } from "zod";
import { contextMediaUrl } from "../../shared/media-url";

// Hex's `annotation.json` (ADR 065), as far as core reads it: the files it
// names, to adopt them; and what the conversation shows of an annotation,
// each file as a `sondine-media:` URL whose version says which one. Fields
// core does not read are left aside; a missing list is an empty one.

const time = z.number().min(0).default(0);

const Manifest = z.object({
  formatVersion: z.literal(1),
  annotation: z.object({
    durationMs: time,
    target: z
      .object({ frame: z.object({ width: z.number().positive(), height: z.number().positive() }) })
      .optional(),
    strokes: z
      .array(z.object({ t0: time, t1: time, pts: z.array(z.int()).default([]) }))
      .default([]),
    marks: z
      .array(
        z.object({
          description: z.string(),
          shape: z
            .enum(["circle", "underline", "line", "arrow", "tap", "pin", "mark", "flag"])
            .catch("mark"),
          t0: time,
        }),
      )
      .default([]),
    keyframes: z
      .array(
        z.object({
          index: z.int().positive(),
          t: time,
          file: z.string(),
          said: z.string().nullish(),
        }),
      )
      .default([]),
    contactSheet: z.string().default(""),
    /**
     * Pieces on the annotation's clock: one per capture since ADR 065's
     * amendment, which may start after the stroke that began it.
     */
    videoSegments: z
      .array(
        z.object({
          file: z.string(),
          /** `filmed`; `buffer` in annotations made before ADR 065's amendment. */
          kind: z.string().optional(),
          startMs: z.number().default(0),
          durationMs: time,
          /** The display it filmed, when not the annotation's (a call's moment on another). */
          target: z
            .object({
              frame: z.object({ width: z.number().positive(), height: z.number().positive() }),
            })
            .optional(),
        }),
      )
      .default([]),
  }),
});

export type AnnotationManifest = z.output<typeof Manifest>["annotation"];

/** The manifest's annotation; throws when it is not one. */
export function manifestOf(json: string): AnnotationManifest {
  return Manifest.parse(JSON.parse(json)).annotation;
}

/** A width over height when the manifest does not say (a 16:10 display). */
const DEFAULT_ASPECT = 16 / 10;

/** What the conversation shows of an annotation; null when its manifest cannot be read. */
export function annotationView(itemId: number, row: AnnotationRow): ContextAnnotation | null {
  let manifest: AnnotationManifest;
  try {
    manifest = manifestOf(row.manifest);
  } catch {
    return null;
  }
  const files = new Map(row.files.map((file) => [file.name, file]));
  const url = (name: string) => {
    const file = files.get(name);
    return file === undefined
      ? null
      : contextMediaUrl({ itemId, version: file.sha256.slice(0, 16) });
  };
  const filmExpired = row.filmExpiredAtMs !== null;
  const aspectOf = (frame: { width: number; height: number } | undefined) =>
    frame === undefined ? DEFAULT_ASPECT : Math.min(frame.width / frame.height, 100);
  const aspect = aspectOf(manifest.target?.frame);
  return {
    durationMs: Math.max(0, Math.round((row.endUs - row.startUs) / 1_000)),
    aspect,
    filmExpired,
    // An older annotation's buffer piece is no moment of its own.
    moments: manifest.videoSegments
      .filter((piece) => piece.kind !== "buffer")
      .map((piece) => ({
        startMs: Math.max(0, Math.round(piece.startMs)),
        durationMs: Math.round(piece.durationMs),
      }))
      .toSorted((a, b) => a.startMs - b.startMs),
    pieces: filmExpired
      ? []
      : manifest.videoSegments.flatMap((piece) => {
          const pieceUrl = files.get(piece.file)?.role === "film" ? url(piece.file) : null;
          return pieceUrl === null
            ? []
            : [
                {
                  url: pieceUrl,
                  startMs: Math.round(piece.startMs),
                  durationMs: Math.round(piece.durationMs),
                  aspect: piece.target === undefined ? aspect : aspectOf(piece.target.frame),
                },
              ];
        }),
    strokes: manifest.strokes.map((stroke) => ({
      t0: Math.round(stroke.t0),
      t1: Math.round(stroke.t1),
      pts: stroke.pts,
    })),
    keyframes: manifest.keyframes.map((keyframe) => ({
      index: keyframe.index,
      tMs: Math.round(keyframe.t),
      image: url(keyframe.file),
      said: keyframe.said ?? null,
    })),
    sheet: manifest.contactSheet === "" ? null : url(manifest.contactSheet),
    marks: manifest.marks.map((mark) => ({
      shape: mark.shape,
      tMs: Math.round(mark.t0),
      description: mark.description,
    })),
  };
}
