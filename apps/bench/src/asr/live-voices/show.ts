import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A film of a live run (live.cpp): what was on the screen at each moment, with the sound it was hearing. Every text
// shows at the second its log says it came out, compute included. For audio whose licence allows it, never SUMM-RE.
//
//   node show.ts LOG.jsonl AUDIO OUT.mp4 CHROME TITLE CREDIT [NAME,NAME...]
//
// AUDIO is what the run heard, in any form ffmpeg reads. CHROME is the browser's binary, run headless on a profile of
// its own. NAMEs replace « Voix 1 » and so on, in the diarizer's order.

const [log, audio, out, chrome, title, credit, names = ""] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string?,
];
const WIDTH = 1280;
const HEIGHT = 720;
const COLORS = [
  "#2563eb",
  "#c2410c",
  "#15803d",
  "#a21caf",
  "#0e7490",
  "#a16207",
  "#be123c",
  "#4338ca",
];

interface Reading {
  readonly type: string;
  readonly turn: number;
  readonly speaker: number;
  readonly start: number;
  readonly at: number;
  readonly text: string;
}

const events = readFileSync(log, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as Reading & { audio?: number });
const readings = events.filter((e) => e.type === "provisional" || e.type === "final");
const length = events.at(-1)?.audio ?? 0;
const name = (speaker: number) =>
  names.split(",").filter((n) => n !== "")[speaker] ?? `Voix ${speaker + 1}`;
const html = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The page at a moment: the turns known by then in the order they were said, a voice's neighbours in one block. */
function page(at: number): string {
  const turns = new Map<number, Reading>();
  for (const e of readings) if (e.at <= at) turns.set(e.turn, e);
  const blocks: { speaker: number; parts: string[] }[] = [];
  for (const turn of [...turns.values()].toSorted((a, b) => a.start - b.start)) {
    if (turn.text.trim() === "") continue;
    const part = `<span class="${turn.type}">${html(turn.text.trim())}</span>`;
    const last = blocks.at(-1);
    if (last?.speaker === turn.speaker) last.parts.push(part);
    else blocks.push({ speaker: turn.speaker, parts: [part] });
  }
  const clock = `${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2, "0")}`;
  return `<header><b>${html(title)}</b><i>${clock}</i></header><main><div>${blocks
    .slice(-14)
    .map(
      ({ speaker, parts }) =>
        `<section><h2 style="color:${COLORS[speaker % COLORS.length]}">${html(name(speaker))}</h2><p>${parts.join(" ")}</p></section>`,
    )
    .join(
      "",
    )}</div></main><footer><span><em>gris</em> provisoire · <strong>noir</strong> définitif</span><span>${html(credit)}</span></footer>`;
}

const STYLE = `*{margin:0;box-sizing:border-box}body{width:${WIDTH}px;height:${HEIGHT}px;display:flex;flex-direction:column;
font:22px/1.42 -apple-system,system-ui;color:#18181b;background:#fafaf9}header{display:flex;justify-content:space-between;
padding:20px 40px;border-bottom:1px solid #e7e5e4;font-size:19px}header i{font-style:normal;font-variant-numeric:tabular-nums;color:#57534e}
main{flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;padding:0 40px 20px}
section{display:grid;grid-template-columns:130px 1fr;padding-top:12px}h2{font-size:18px;line-height:31px;font-weight:600}
.provisional,em{color:#8f8a86;font-style:normal}footer{display:flex;justify-content:space-between;gap:40px;padding:12px 40px;
border-top:1px solid #e7e5e4;font-size:14px;color:#57534e}strong{font-weight:400;color:#18181b}`;

const work = mkdtempSync(join(tmpdir(), "live-voices-show-"));
const browser = spawn(
  chrome,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${join(work, "profile")}`,
    "--no-first-run",
    "--disable-extensions",
    "--disable-background-networking",
    `--window-size=${WIDTH},${HEIGHT}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
try {
  const address = await new Promise<string>((resolve, reject) => {
    let said = "";
    browser.stderr.on("data", (chunk: Buffer) => {
      said += chunk.toString();
      const found = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(said);
      if (found?.[1] !== undefined) resolve(`http://127.0.0.1:${found[1]}`);
    });
    browser.on("exit", () => reject(new Error("the browser stopped")));
  });
  const tabs = (await (await fetch(`${address}/json`)).json()) as {
    type: string;
    webSocketDebuggerUrl: string;
  }[];
  const tab = tabs.find((t) => t.type === "page");
  if (tab === undefined) throw new Error("no page");
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const waiting = new Map<number, (result: { data?: string }) => void>();
  socket.addEventListener("message", ({ data }) => {
    const answer = JSON.parse(String(data)) as { id?: number; result?: { data?: string } };
    if (answer.id !== undefined) waiting.get(answer.id)?.(answer.result ?? {});
  });
  const ask = (method: string, params: object) =>
    new Promise<{ data?: string }>((resolve) => {
      waiting.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  await ask("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await ask("Runtime.evaluate", {
    expression: `document.head.innerHTML = ${JSON.stringify(`<style>${STYLE}</style>`)}`,
  });

  // One image each time the page changes: a text comes out, or the clock moves.
  const last = Math.max(length, ...readings.map((e) => e.at)) + 1;
  const moments = [
    ...new Set([
      0,
      ...readings.map((e) => e.at),
      ...Array.from({ length: Math.floor(last) }, (_, i) => i + 1),
    ]),
  ].toSorted((a, b) => a - b);
  mkdirSync(join(work, "frames"));
  const list: string[] = [];
  for (const [i, at] of moments.entries()) {
    await ask("Runtime.evaluate", {
      expression: `document.body.innerHTML = ${JSON.stringify(page(at))}`,
    });
    const { data = "" } = await ask("Page.captureScreenshot", { format: "png" });
    const file = join(work, "frames", `${i}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    list.push(`file '${file}'`, `duration ${((moments[i + 1] ?? last) - at).toFixed(3)}`);
  }
  socket.close();
  writeFileSync(join(work, "list.txt"), `${list.join("\n")}\n`);
  execFileSync(
    "ffmpeg",
    [
      "-v error -y -f concat -safe 0 -i".split(" "),
      join(work, "list.txt"),
      ["-i", audio],
      "-map 0:v -map 1:a -vf fps=25,format=yuv420p".split(" "),
      "-c:v libx264 -crf 20 -c:a aac -b:a 128k -movflags +faststart".split(" "),
      ["-metadata", `title=${title}`, "-metadata", `copyright=${credit}`],
      out,
    ].flat(),
    { stdio: "inherit" },
  );
  console.log(`${out}: ${moments.length} images, ${last.toFixed(1)} s`);
} finally {
  const gone = new Promise((resolve) => browser.once("exit", resolve));
  if (browser.exitCode === null) {
    browser.kill();
    await gone;
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
