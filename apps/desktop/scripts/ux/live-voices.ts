// Plays a recording into the whole app, on fake audio hardware and its own
// data folder, and writes what the live text shows and when (ADR 068): the
// quality, the delays and the cost of near-live voices as a person gets them.
// Recordings and results stay outside the repository.
//
// Usage: node scripts/ux/live-voices.ts <folder> [--mic x.pcm] [--call x.pcm]
//   --parakeet <file>   the live model, its pinned file
//   --diarizer <file>   the voices' model; without it the live text has none
//   [--weights <file>]  other weights the live model is read from, for a trial
//   [--speech <binary>] the speech.cpp worker
//   [--seconds n] [--build] [--name run] [--locale fr|en]
//   [--shots 40,70]     the window at these seconds, in light and dark, then the
//                       conversation ended and why its text is provisional
//   [--film]            the window about five times a second, in film/
//
// Writes <folder>/<name>/: screen.jsonl (each change on screen: wall ms, the
// last turns, the sentence being said), text.json (the live text stored, as
// apps/bench's score.py reads it), processes.jsonl (each minute, every
// process's memory and CPU time), app.log.

import { registerHooks } from "node:module";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || context.parentURL?.endsWith(".ts") !== true) throw error;
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        return nextResolve(`${specifier}/index.ts`, context);
      }
    }
  },
});

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mic: { type: "string" },
    call: { type: "string" },
    parakeet: { type: "string" },
    diarizer: { type: "string" },
    weights: { type: "string" },
    speech: { type: "string" },
    seconds: { type: "string" },
    build: { type: "boolean", default: false },
    name: { type: "string", default: "run" },
    locale: { type: "string", default: "fr" },
    shots: { type: "string" },
    film: { type: "boolean", default: false },
  },
});
const folder = resolve(positionals[0] ?? "");
const { mic, call, parakeet, diarizer, weights, speech } = values;
if (positionals[0] === undefined || parakeet === undefined || (mic ?? call) === undefined)
  throw new Error("usage: node scripts/ux/live-voices.ts <folder> --parakeet x --mic|--call x.pcm");

const fr = values.locale === "fr";
const run = join(folder, values.name);
if (existsSync(run)) throw new Error(`${run} exists: name another run`);
const home = join(run, "home");
const data = join(run, "data");
const sounds = join(run, "sounds");
for (const dir of [home, data, sounds]) mkdirSync(dir, { recursive: true });
// Everything the app and its tools keep goes here, never to the user's home.
process.env["HOME"] = home;

const clone = (from: string, to: string) => copyFileSync(from, to, constants.COPYFILE_FICLONE);
if (mic !== undefined) clone(mic, join(sounds, "mic.pcm"));
if (call !== undefined) clone(call, join(sounds, "call.pcm"));
process.env["SONDINE_FAKE_SOUNDS"] = sounds;

const { PARAKEET_ARTIFACT, DIARIZER_ARTIFACT, importArtifact, modelsDirectory } =
  await import("@sondine/engines");
const root = modelsDirectory(home);
await importArtifact({ root, artifact: PARAKEET_ARTIFACT, source: parakeet });
if (diarizer !== undefined)
  await importArtifact({ root, artifact: DIARIZER_ARTIFACT, source: diarizer });

if (speech !== undefined) {
  let worker = resolve(speech);
  if (weights !== undefined) {
    // The store takes its pinned files only: the worker is given the trial's weights instead.
    worker = join(run, "speech-with-other-weights");
    writeFileSync(
      worker,
      `#!/bin/zsh
args=()
for a in "$@"; do
  [[ $a == *${PARAKEET_ARTIFACT.artifactId}* ]] && a=${JSON.stringify(resolve(weights))}
  args+=("$a")
done
exec ${JSON.stringify(resolve(speech))} "\${args[@]}"
`,
    );
    chmodSync(worker, 0o755);
  }
  process.env["SONDINE_SPEECH_BINARY"] = worker;
}

const { USAGE_REPORT_VERSION } = await import("@sondine/protocol");
const { openDatabase, setLiveEnabled, setUsageConsent } = await import("@sondine/db");
{
  const db = openDatabase(join(data, "sondine.db"));
  const now = Date.now();
  setLiveEnabled(db, true, now);
  setUsageConsent(db, { answer: "no", version: USAGE_REPORT_VERSION, atMs: now });
  db.statement("INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)").run(
    "onboarding",
    JSON.stringify({
      origin: "existing-install",
      step: "start",
      startedAtMs: now,
      completedAtMs: now,
      goal: null,
    }),
    now,
  );
  db.close();
}

const { launch } = await import("./launch.ts");
const {
  page,
  pgid,
  stop: quit,
} = await launch({
  data,
  preview: true,
  build: values.build,
  locale: values.locale,
  log: join(run, "app.log"),
  onStarted: (stop) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => void stop().then(() => process.exit(1)));
  },
});

/** Every process the app started, its memory as Activity Monitor counts it and its CPU time. */
function processes() {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,time=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const found = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line);
      if (found === null) return [];
      const [, pid, ppid, group, time, command] = found;
      return [{ pid: Number(pid), ppid: Number(ppid), group: Number(group), time, command }];
    });
  const ours = new Set(rows.filter((row) => row.group === pgid).map((row) => row.pid));
  for (let size = -1; size !== ours.size;) {
    size = ours.size;
    for (const row of rows) if (ours.has(row.ppid)) ours.add(row.pid);
  }
  const memory = new Map(
    execFileSync("top", ["-l", "1", "-stats", "pid,mem"], { encoding: "utf8" })
      .split("\n")
      .flatMap((line) => {
        const found = /^(\d+)\*?\s+(\d+)([BKMG])/u.exec(line.trim());
        if (found === null) return [];
        const scale = { B: 1 / 1024 ** 2, K: 1 / 1024, M: 1, G: 1024 }[found[3] ?? "M"] ?? 1;
        return [[Number(found[1]), Math.round(Number(found[2]) * scale)] as const];
      }),
  );
  return rows
    .filter((row) => ours.has(row.pid))
    .map((row) => ({
      pid: row.pid,
      mb: memory.get(row.pid) ?? null,
      cpu: row.time,
      // Its name and kind: no path, no argument.
      name:
        /--type=(\S+)/u.exec(row.command ?? "")?.[1] ??
        row.command?.split(/\s-/u)[0]?.split("/").at(-1),
    }));
}

try {
  // Listening, the helper up and quiet: then the recording.
  await sleep(8000);
  writeFileSync(join(sounds, "go"), "");
  while (!existsSync(join(sounds, "started"))) await sleep(50);
  const startedAt = Number(readFileSync(join(sounds, "started"), "utf8"));
  const length = Math.max(...[mic, call].flatMap((f) => (f ? [statSync(f).size / 32_000] : [])));
  const seconds = Math.min(length, Number(values.seconds ?? length));
  const end = startedAt + seconds * 1000;
  console.log(JSON.stringify({ run, pgid, startedAt, seconds: Math.round(seconds) }));

  // The app keeps the file: a second, read-only look at it.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(data, "sondine.db"), { readOnly: true });
  const episodes = () => db.prepare("SELECT id FROM episodes ORDER BY started_at_ms").all();
  while (episodes().length === 0) {
    if (Date.now() > startedAt + 120_000) throw new Error("no conversation began");
    await sleep(250);
  }
  const episode = Number(episodes()[0]?.["id"]);
  await page.go(`/episode/${episode}`);
  await page.eval(`(() => {
    window.__seen = [];
    let before = "";
    const look = () => {
      const list = document.querySelector("#main ol");
      if (list === null) return;
      const turns = [...list.children].slice(-8).map((li) => {
        const p = li.querySelector("p");
        return [
          li.querySelector(".font-medium.text-body-s")?.textContent ?? null,
          [...(p?.querySelectorAll("[data-segment-id]") ?? [])].map((s) => s.textContent).join(" "),
          p?.querySelector(".chat-shimmer")?.textContent ?? "",
        ];
      });
      const now = JSON.stringify(turns);
      if (now === before) return;
      before = now;
      window.__seen.push({ at: Date.now(), count: list.children.length, turns });
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
    look();
  })()`);

  let sampled = 0;
  const collect = async () => {
    const seen = await page.eval<object[]>("window.__seen.splice(0)");
    for (const one of seen) appendFileSync(join(run, "screen.jsonl"), `${JSON.stringify(one)}\n`);
  };
  const filming = { on: values.film };
  /** The player, opened before there was any sound, put away. */
  const closePlayer = () =>
    page.click(fr ? "Fermer le lecteur" : "Close the player").catch(() => null);
  /** Each image named by its moment in the recording, in ms. */
  const film = async () => {
    mkdirSync(join(run, "film"));
    await closePlayer();
    while (filming.on) {
      const at = Date.now() - startedAt;
      writeFileSync(
        join(run, "film", `${String(at).padStart(8, "0")}.png`),
        await page.screenshot(),
      );
      await sleep(Math.max(0, startedAt + at + 200 - Date.now()));
    }
  };
  /** The live text as stored now: a conversation's, in seconds of the recording. */
  const stored = () =>
    db
      .prepare(
        `SELECT s.episode_id AS episode, s.start_ms AS startMs, s.end_ms AS endMs, s.speaker_label AS speaker, s.text
         FROM segments s JOIN episode_analysis a ON a.run_id = s.run_id AND a.stage = 'asr_live'
         ORDER BY s.start_ms, s.id`,
      )
      .all();
  let text: ReturnType<typeof stored> = [];
  const filmed = values.film ? film() : null;
  /** The window in both themes. */
  const shoot = async (name: string) => {
    await closePlayer();
    for (const scheme of ["dark", "light"] as const) {
      await page.colorScheme(scheme);
      await sleep(400);
      writeFileSync(join(run, `${name}-${scheme}.png`), await page.screenshot());
    }
  };
  const shots = (values.shots?.split(",") ?? []).map(Number);
  // A little past its end: the last sentence is written, the conversation still open.
  while (Date.now() < end + 15_000) {
    await collect();
    if (Date.now() - startedAt > (shots[0] ?? Infinity) * 1000) {
      await shoot(String(shots.shift()));
    }
    const now = stored();
    if (now.length > 0) text = now;
    if (Date.now() - sampled >= 60_000) {
      sampled = Date.now();
      const at = Math.round((sampled - startedAt) / 1000);
      appendFileSync(
        join(run, "processes.jsonl"),
        `${JSON.stringify({ at, processes: processes() })}\n`,
      );
    }
    await sleep(1000);
  }
  filming.on = false;
  await filmed;
  await collect();
  writeFileSync(join(run, "page.png"), await page.screenshot());
  if (values.shots !== undefined) {
    await page.eval('document.querySelector("#main").scrollTo({ top: 0 })');
    await sleep(600);
    await page.click(fr ? "Terminer" : "End");
    await page.waitFor(
      'document.querySelector("span[role=button][aria-haspopup]") !== null',
      30_000,
    );
    await page.click("span[role=button][aria-haspopup]");
    await sleep(600);
    await shoot("ended");
  }
  const at = (ms: unknown) => Math.max(0, (Number(ms) - startedAt) / 1000);
  writeFileSync(
    join(run, "text.json"),
    JSON.stringify({
      startedAt,
      segments: text.map((s) => ({
        speaker: String(s["speaker"]),
        start: at(s["startMs"]),
        end: at(s["endMs"]),
        text: s["text"],
      })),
    }),
  );
  console.log(
    JSON.stringify({
      conversations: episodes().length,
      sentences: text.length,
      voices: [...new Set(text.map((s) => s["speaker"]))],
    }),
  );
  db.close();
} finally {
  page.close();
  await quit();
}
