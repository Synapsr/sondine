import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { frNormTokens, sumErrorCounts, wordErrorRate, type ErrorCounts } from "@sondine/core";
import {
  dictationHistory,
  keepPausedDictation,
  loadAnalysisInput,
  openDatabase,
  openReadOnlyDatabase,
  publishAnalysis,
  type DictationHistoryCursor,
  type DictationHistoryItem,
} from "@sondine/db";
import {
  COHERE_TRANSCRIBE_2_ARTIFACT,
  createParakeetEngine,
  createTranscribeEngine,
  PARAKEET_ULTRA_ARTIFACT,
  PARAKEET_V3_ARTIFACT,
  type AsrEngine,
  type CatalogArtifact,
  type InstalledArtifact,
} from "@sondine/engines";
import { describe, it } from "vitest";
import { DATA_LAYOUT } from "../../shared/data-layout";
import { createTrackAudioReader } from "../audio/read-track-audio";
import { dictationStretches } from "./episode-audio";
import { archiveDictation } from "./keep-paused";

// Opt-in: Parakeet v3 against Ultra on the dictations a Sondine keeps, with
// their audio. Numbers only: no text, no word, no name is printed or written.
//
//   SONDINE_BENCH=1 SONDINE_COMPARE_DATA=<Sondine's data folder> \
//   SONDINE_SPEECH_BINARY=<speech> SONDINE_PARAKEET_V3_MODEL=<v3 .gguf> \
//   SONDINE_PARAKEET_ULTRA_MODEL=<Ultra .gguf> [SONDINE_BENCH_LIMIT=1000] [SONDINE_BENCH_JSON=<out.json>] \
//   [SONDINE_REFERENCE_MODEL=<Cohere Transcribe 2 .gguf> SONDINE_TRANSCRIBE_BINARY=<sondine-transcribe-worker>] \
//     pnpm --filter @sondine/desktop exec vitest run --silent=false src/core/dictation/compare-parakeet-bench.test.ts
//
// Sondine's data folder is only read: its database is copied into a private
// folder (0700) and opened read only there, the copy erased once the
// dictations are read; the audio is read from the folder's archive and spool.
// Best with Sondine quit, on a quiet Mac: the models run one after the
// other, each alone, never beside each other, and the model files are
// checked against their pinned sha256 first.
//
// What is compared: each model's words against the text Sondine kept for the
// dictation (its transcript, written by the model that dictated it, with the
// Vocabulary: v3 for most, so v3 starts ahead), the two models against each
// other, by length (under 3 s and longer), and what each costs. fr-norm's
// French path scores every dictation.
//
// The kept text was mostly written by v3, so it is no judge between them.
// With SONDINE_REFERENCE_MODEL, Cohere Transcribe 2 (transcribe.cpp's worker,
// ADR 056's most accurate dictation model) hears every dictation too, after
// them and alone, and judges: each model's WER against its text, how many
// dictations each is closer on, and the share where each writes a common
// English word the reference does not have (`slips.py`'s list).
//
// A test base: SONDINE_COMPARE_MAKE=<empty folder> writes one, synthetic
// dictations (three macOS `say` voices) with the sentence said as their
// transcript, to try it on: short ones under 3 s, and French with English
// words in it, all longer; there the kept text is what was said.

const enabled = process.env["SONDINE_BENCH"] === "1";
const dataDir = process.env["SONDINE_COMPARE_DATA"] ?? "";
const make = process.env["SONDINE_COMPARE_MAKE"] ?? "";
const speechBinary = process.env["SONDINE_SPEECH_BINARY"] ?? "";
const files: Record<"v3" | "ultra", string> = {
  v3: process.env["SONDINE_PARAKEET_V3_MODEL"] ?? "",
  ultra: process.env["SONDINE_PARAKEET_ULTRA_MODEL"] ?? "",
};
const reference = {
  model: process.env["SONDINE_REFERENCE_MODEL"] ?? "",
  binary: process.env["SONDINE_TRANSCRIBE_BINARY"] ?? "",
};
const LIMIT = Number(process.env["SONDINE_BENCH_LIMIT"] ?? "1000");
const RESULTS = process.env["SONDINE_BENCH_JSON"];
const RATE = 16_000;
const SHORT_MS = 3_000;

const sha256Of = (path: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });

/**
 * A private copy of the database. While Sondine has it open (its `-wal` is
 * there), SQLite's backup from a read-only connection; otherwise the file is
 * whole and copied as it is, so that no `-wal` or `-shm` appears beside it.
 */
async function privateCopy(database: string): Promise<{ path: string; remove: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "sondine-compare-"));
  chmodSync(dir, 0o700);
  const path = join(dir, "copy.db");
  if (existsSync(`${database}-wal`)) {
    const source = new DatabaseSync(database, { readOnly: true });
    try {
      await backup(source, path);
    } finally {
      source.close();
    }
  } else {
    copyFileSync(database, path);
  }
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

interface Dictation {
  readonly samples: Int16Array;
  readonly kept: readonly string[];
}

/** The dictations with their audio and their text, newest first, at most `LIMIT`. */
function dictations(database: string): Dictation[] {
  const db = openReadOnlyDatabase(database);
  try {
    const reader = createTrackAudioReader(db, dataDir);
    const out: Dictation[] = [];
    let before: DictationHistoryCursor | undefined;
    while (out.length < LIMIT) {
      const page = dictationHistory(db, {
        limit: 100,
        ...(before === undefined ? {} : { before }),
      });
      for (const item of page.items) {
        const samples = audioOf(db, reader, item);
        if (samples !== null) out.push({ samples, kept: frNormTokens(item.text) });
        if (out.length >= LIMIT) break;
      }
      if (page.next === null) break;
      before = page.next;
    }
    return out;
  } finally {
    db.close();
  }
}

function audioOf(
  db: ReturnType<typeof openReadOnlyDatabase>,
  reader: ReturnType<typeof createTrackAudioReader>,
  item: DictationHistoryItem,
): Int16Array | null {
  if (item.audioGone || item.cancelled || item.text.trim() === "") return null;
  const input = loadAnalysisInput(db, item.episodeId);
  if (input === null || input.context !== "dictation") return null;
  const pieces = dictationStretches(input.regions, item.part ?? undefined).map((stretch) => {
    const audio = reader(stretch);
    return audio.missing.length > 0 ? null : audio.samples;
  });
  if (pieces.length === 0 || pieces.some((piece) => piece === null)) return null;
  const total = pieces.reduce((sum, piece) => sum + (piece?.length ?? 0), 0);
  const samples = new Int16Array(total);
  let at = 0;
  for (const piece of pieces) {
    if (piece === null) continue;
    samples.set(piece, at);
    at += piece.length;
  }
  return total === 0 ? null : samples;
}

/** Common English words French does not have: `apps/bench/src/asr/live-voices/slips.py`'s. */
const ENGLISH = new Set(
  "the and that this what you your yeah they with are was have just know it's i'm don't yes what's that's we thank".split(
    " ",
  ),
);
const WORD = /[a-zà-ÿœ]+(?:'[a-z]+)?/gu;

/** The words of ENGLISH in `text`, as `slips.py` reads them. */
const englishIn = (text: string): ReadonlySet<string> =>
  new Set(
    (text.toLowerCase().replaceAll("’", "'").match(WORD) ?? []).filter((word) => ENGLISH.has(word)),
  );

interface Heard {
  readonly words: readonly string[];
  readonly english: ReadonlySet<string>;
  readonly computeMs: number;
}

const installedAt = (artifact: CatalogArtifact, path: string): InstalledArtifact => ({
  artifactId: artifact.artifactId,
  version: artifact.version,
  dir: join(path, ".."),
  path,
  sizeBytes: artifact.sizeBytes,
  sha256: artifact.sha256,
  licenseId: artifact.license.id,
});

const parakeet = (artifact: CatalogArtifact, path: string) =>
  createParakeetEngine({ speechBinary, artifact: installedAt(artifact, path) });

/** Every dictation through one engine, alone, then let go of. */
async function hear(engine: AsrEngine, all: readonly Dictation[]): Promise<Heard[]> {
  try {
    await engine.load();
    const heard: Heard[] = [];
    for (const [index, dictation] of all.entries()) {
      const result = await engine.transcribe({
        id: `compare-${index}`,
        samples: dictation.samples,
        sampleRate: RATE,
        speakers: false,
        timestamps: false,
      });
      heard.push({
        words: frNormTokens(result.text),
        english: englishIn(result.text),
        computeMs: result.metrics.computeMs,
      });
    }
    return heard;
  } finally {
    await engine.unload();
  }
}

/** Pooled WER in percent; null for no dictation. */
const rate = (counts: readonly ErrorCounts[]) => {
  const total = sumErrorCounts(counts);
  return counts.length === 0 || total.rate === null ? null : Math.round(total.rate * 10_000) / 100;
};

const quantile = (values: readonly number[], share: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
};

/** The dictations by length: all, under 3 s, and from 3 s on. */
const groupsOf = (all: readonly Dictation[]) => ({
  all: all.map((_, index) => index),
  short: all.flatMap((d, index) => ((d.samples.length * 1000) / RATE < SHORT_MS ? [index] : [])),
  longer: all.flatMap((d, index) => ((d.samples.length * 1000) / RATE >= SHORT_MS ? [index] : [])),
});

function summary(all: readonly Dictation[], v3: readonly Heard[], ultra: readonly Heard[]) {
  const groups = groupsOf(all);
  const against = (heard: readonly Heard[], indexes: readonly number[]) =>
    rate(
      indexes.map((index) =>
        wordErrorRate(all[index]?.kept ?? [], heard[index]?.words ?? [], { alignment: false }),
      ),
    );
  const model = (heard: readonly Heard[]) => ({
    werAgainstKeptText: Object.fromEntries(
      Object.entries(groups).map(([name, indexes]) => [name, against(heard, indexes)]),
    ),
    empty: heard.filter((entry) => entry.words.length === 0).length,
    computeMs: {
      median: quantile(
        heard.map((entry) => entry.computeMs),
        0.5,
      ),
      p95: quantile(
        heard.map((entry) => entry.computeMs),
        0.95,
      ),
    },
  });
  return {
    dictations: Object.fromEntries(
      Object.entries(groups).map(([name, indexes]) => [name, indexes.length]),
    ),
    audioSeconds: Math.round(all.reduce((sum, d) => sum + d.samples.length, 0) / RATE),
    v3: model(v3),
    ultra: model(ultra),
    between: {
      werUltraAgainstV3: rate(
        all.map((_, index) =>
          wordErrorRate(v3[index]?.words ?? [], ultra[index]?.words ?? [], { alignment: false }),
        ),
      ),
      sameWords: all.filter(
        (_, index) => v3[index]?.words.join(" ") === ultra[index]?.words.join(" "),
      ).length,
      ultraCloserToKeptText: all.filter((dictation, index) => {
        const errors = (heard: readonly Heard[]) =>
          wordErrorRate(dictation.kept, heard[index]?.words ?? [], { alignment: false }).errors;
        return errors(ultra) < errors(v3);
      }).length,
      v3CloserToKeptText: all.filter((dictation, index) => {
        const errors = (heard: readonly Heard[]) =>
          wordErrorRate(dictation.kept, heard[index]?.words ?? [], { alignment: false }).errors;
        return errors(v3) < errors(ultra);
      }).length,
    },
  };
}

/** v3 and Ultra judged by the reference's text instead of the kept one. */
function judged(
  all: readonly Dictation[],
  v3: readonly Heard[],
  ultra: readonly Heard[],
  judge: readonly Heard[],
) {
  const groups = groupsOf(all);
  const errors = (heard: readonly Heard[], index: number) =>
    wordErrorRate(judge[index]?.words ?? [], heard[index]?.words ?? [], { alignment: false });
  const wer = (heard: readonly Heard[]) =>
    Object.fromEntries(
      Object.entries(groups).map(([name, indexes]) => [
        name,
        rate(indexes.map((index) => errors(heard, index))),
      ]),
    );
  /** Percent of the dictations where it writes an English word the reference does not have. */
  const slips = (heard: readonly Heard[]) =>
    all.length === 0
      ? null
      : Math.round(
          (1000 *
            all.filter((_, index) =>
              [...(heard[index]?.english ?? [])].some((word) => !judge[index]?.english.has(word)),
            ).length) /
            all.length,
        ) / 10;
  return {
    model: COHERE_TRANSCRIBE_2_ARTIFACT.label,
    empty: judge.filter((entry) => entry.words.length === 0).length,
    werAgainstReference: { v3: wer(v3), ultra: wer(ultra) },
    ultraCloser: all.filter((_, index) => errors(ultra, index).errors < errors(v3, index).errors)
      .length,
    v3Closer: all.filter((_, index) => errors(v3, index).errors < errors(ultra, index).errors)
      .length,
    englishNotInReferencePercent: { v3: slips(v3), ultra: slips(ultra) },
  };
}

describe.runIf(enabled && dataDir !== "")("Parakeet v3 against Ultra on kept dictations", () => {
  it("prints numbers only", async () => {
    for (const [name, artifact] of [
      ["v3", PARAKEET_V3_ARTIFACT],
      ["ultra", PARAKEET_ULTRA_ARTIFACT],
    ] as const) {
      if ((await sha256Of(files[name])) !== artifact.sha256) {
        throw new Error(`SONDINE_PARAKEET_${name.toUpperCase()}_MODEL is not ${artifact.label}`);
      }
    }
    const judging = reference.model !== "";
    if (judging) {
      if (reference.binary === "") throw new Error("SONDINE_TRANSCRIBE_BINARY is needed too");
      if ((await sha256Of(reference.model)) !== COHERE_TRANSCRIBE_2_ARTIFACT.sha256) {
        throw new Error(`SONDINE_REFERENCE_MODEL is not ${COHERE_TRANSCRIBE_2_ARTIFACT.label}`);
      }
    }
    const copy = await privateCopy(join(dataDir, DATA_LAYOUT.database));
    let all: Dictation[];
    try {
      all = dictations(copy.path);
    } finally {
      copy.remove();
    }
    const v3 = await hear(parakeet(PARAKEET_V3_ARTIFACT, files.v3), all);
    const ultra = await hear(parakeet(PARAKEET_ULTRA_ARTIFACT, files.ultra), all);
    const judge = judging
      ? await hear(
          createTranscribeEngine({
            transcribeBinary: reference.binary,
            artifact: installedAt(COHERE_TRANSCRIBE_2_ARTIFACT, reference.model),
          }),
          all,
        )
      : null;
    const result = {
      ...summary(all, v3, ultra),
      ...(judge === null ? {} : { reference: judged(all, v3, ultra, judge) }),
    };
    console.log(JSON.stringify(result, null, 2));
    if (RESULTS !== undefined) writeFileSync(RESULTS, `${JSON.stringify(result, null, 2)}\n`);
  }, 3_600_000);
});

/** A voice of `say`, at 16 kHz: synthetic, made here and deleted. */
function said(dir: string, voice: string, text: string): Int16Array {
  const aiff = join(dir, "said.aiff");
  const wav = join(dir, "said.wav");
  execFileSync("say", ["-v", voice, "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
  const bytes = readFileSync(wav);
  const data = bytes.indexOf("data", 12, "latin1");
  const pcm = new Int16Array(bytes.readUInt32LE(data + 4) / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(data + 8 + i * 2);
  rmSync(aiff);
  rmSync(wav);
  return pcm;
}

/** Said under 3 s: « short » in the summary. */
const SHORT = [
  "Oui.",
  "D'accord, merci.",
  "Rappelle-moi demain.",
  "Envoie-le à Camille.",
  "On se voit à midi ?",
  "Je suis en retard.",
  "Ajoute du lait.",
  "Ça marche, à tout à l'heure.",
  "Supprime la dernière phrase.",
  "Appelle le dentiste.",
  "Bonne soirée à tous.",
  "C'est noté.",
];

/** French with English words, longer than 3 s: « longer » in the summary. */
const MIXED = [
  "On fait un point sur le backlog et sur la roadmap jeudi matin.",
  "Je t'envoie le lien du meeting sur Slack juste après le call.",
  "Pour la démo de vendredi, je partage mon écran et on ouvre le dashboard.",
  "Il faut merger la pull request avant de lancer le build de la release.",
  "Le feedback des users sur l'onboarding est plutôt bon cette semaine.",
  "Peux-tu mettre à jour le spreadsheet avec les KPI du dernier sprint ?",
  "Le workshop avec le client est décalé, je te forwarde l'invitation.",
  "On a un bug sur le checkout quand le cache du navigateur est vide.",
  "Je bloque un slot dans ton agenda pour la review du design.",
  "La deadline du pitch deck est lundi, on se cale un brainstorming demain.",
];

/** macOS voices of France: synthetic, made here and deleted. */
const VOICES = ["Thomas", "Jacques", "Flo (Français (France))"];

const SYNTHETIC = VOICES.flatMap((voice) =>
  [...SHORT, ...MIXED].map((text) => [voice, text] as const),
);

describe.runIf(enabled && make !== "")("a test base of synthetic dictations", () => {
  it("writes them, with their audio and their transcript", () => {
    if (existsSync(join(make, DATA_LAYOUT.database))) throw new Error(`${make} holds a database`);
    mkdirSync(make, { recursive: true, mode: 0o700 });
    const db = openDatabase(join(make, DATA_LAYOUT.database));
    const work = mkdtempSync(join(tmpdir(), "sondine-compare-make-"));
    try {
      let wall = Date.UTC(2026, 11, 20, 9, 0, 0);
      for (const [index, [voice, text]] of SYNTHETIC.entries()) {
        const pcm = said(work, voice, text);
        const source = join(work, "dictation.pcm");
        writeFileSync(source, Buffer.from(pcm.buffer));
        const uid = `synthetic-${index}`;
        const archived = archiveDictation(
          source,
          pcm.length,
          { dataDir: make, archiveDir: DATA_LAYOUT.archiveDir, spoolDir: DATA_LAYOUT.spoolDir },
          uid,
        );
        if (archived === null) throw new Error("nothing archived");
        const kept = keepPausedDictation(db, {
          uid,
          sampleRate: RATE,
          sampleCount: archived.sampleCount,
          startedWallMs: wall,
          archiveRelPath: archived.archiveRelPath,
          spoolRelPath: archived.spoolRelPath,
          chunks: archived.chunks,
          cancelled: false,
          nowMs: wall,
        });
        if (kept === null) throw new Error("not kept");
        const endMs = wall + Math.round((pcm.length * 1000) / RATE);
        const generation = db
          .statement("SELECT input_generation FROM episodes WHERE id = ?")
          .get(kept.episodeId)?.["input_generation"];
        const run = db
          .statement(
            `INSERT INTO analysis_runs (episode_id, stage, status, engine_id, engine_version,
               engine_runtime, adapter_class, input_hash, input_generation, started_at_ms)
             VALUES (?, 'asr', 'succeeded', 'parakeet-tdt-0.6b-v3', '1', 'speech.cpp 0.9.3',
               'product', ?, ?, ?) RETURNING id`,
          )
          .get(kept.episodeId, `synthetic-${index}`, Number(generation), wall)?.["id"];
        const span = {
          trackRunId: kept.trackRunId,
          sampleStart: 0,
          sampleEnd: pcm.length,
          startMs: wall,
          endMs,
          speakerLabel: "S1",
        };
        const published = publishAnalysis(db, {
          episodeId: kept.episodeId,
          stage: "asr",
          runId: Number(run),
          inputGeneration: Number(generation),
          segments: [{ ...span, text }],
          turns: [span],
          nowMs: endMs,
        });
        if (!published.published) throw new Error(`not published: ${published.reason}`);
        wall = endMs + 60_000;
      }
    } finally {
      db.close();
      rmSync(work, { recursive: true, force: true });
    }
  }, 900_000);
});
