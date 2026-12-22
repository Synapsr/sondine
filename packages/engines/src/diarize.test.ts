import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDiarization, speechDiarizer, waveFile, type VoiceTurn } from "./diarize.ts";

const turn = (speaker: string, start: number, end: number): VoiceTurn => ({ speaker, start, end });

describe("parseDiarization", () => {
  it("reads speech.cpp's JSON line, and drops a segment it cannot read", () => {
    const line = JSON.stringify({
      file: "/dev/stdin",
      segments: [
        { start: 0, end: 1.5, speaker: 0 },
        { start: 2, end: 2, speaker: 1 },
        { start: 3, end: 4, speaker: 1 },
      ],
    });
    expect(parseDiarization(`${line}\n`)).toEqual([turn("0", 0, 1.5), turn("1", 3, 4)]);
  });

  it("refuses output that is not the diarizer's", () => {
    expect(() => parseDiarization("")).toThrow(/wrote nothing/);
    expect(() => parseDiarization("speech: loaded")).toThrow(/no JSON/);
    expect(() => parseDiarization("{}")).toThrow(/no segments/);
  });
});

describe("waveFile", () => {
  it("writes a 16 kHz mono 16-bit header the size of the samples", () => {
    const file = waveFile(new Int16Array([1, -1, 2]));
    expect(file.subarray(0, 4).toString()).toBe("RIFF");
    expect(file.readUInt32LE(24)).toBe(16_000);
    expect(file.readUInt32LE(40)).toBe(6);
    expect(file.byteLength).toBe(50);
  });
});

/**
 * Waits for `ready`, failing past a generous deadline: long before the test
 * timeout, so a failure still runs `finally` and stops what the test started.
 */
async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`never: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("speechDiarizer", () => {
  it("settles a stopped request when a process it left keeps writing, and closes the pipes on it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-diarizer-"));
    const pidFile = join(dir, "writer.pid");
    const outClosed = join(dir, "stdout-closed");
    const errClosed = join(dir, "stderr-closed");
    const controller = new AbortController();
    let writer: number | undefined;
    try {
      // Killed, the process exits at once; the one it left writes on its stdout
      // and its stderr for 30 s, far past any wait here. It ignores SIGPIPE, so
      // a write on a closed pipe fails instead of killing it: it leaves a mark
      // for that pipe, and ends once both are closed. No duration is measured:
      // without the bound the request settles only when that writer ends, and
      // a pipe left open never gets its mark; either way the test fails.
      const binary = join(dir, "speech");
      writeFileSync(
        binary,
        `#!/bin/sh\nsh -c 'trap "" PIPE; echo $$ > "${pidFile}"; out=1; err=1; i=0; while [ $i -lt 600 ] && [ $((out + err)) -gt 0 ]; do if [ $out = 1 ]; then echo x || { touch "${outClosed}"; out=0; }; fi; if [ $err = 1 ]; then echo y >&2 || { touch "${errClosed}"; err=0; }; fi; sleep 0.05; i=$((i+1)); done' &\ncat >/dev/null\nexec sleep 30\n`,
      );
      chmodSync(binary, 0o755);
      const model = {
        artifactId: "diarizer",
        version: "1",
        dir,
        path: join(dir, "model.gguf"),
        sizeBytes: 0,
        sha256: "",
        licenseId: "test",
      };
      const turns = speechDiarizer(binary, model, { closeGraceMs: 100 })(new Int16Array(16_000), {
        signal: controller.signal,
      });
      // Stopped once the writer runs, which the pid file says.
      await until(
        () => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "",
        "the writer started",
      );
      writer = Number(readFileSync(pidFile, "utf8"));
      controller.abort();
      // Settled by the bound, while the writer still holds the pipes open.
      let settled = false;
      const outcome = turns.then(
        () => "resolved",
        (error: unknown) => error,
      );
      void outcome.finally(() => (settled = true));
      await until(() => settled, "the request settled");
      expect(await outcome).toMatchObject({ code: "cancelled" });
      // Then both pipes are closed on it: its next write on each fails, and it says so.
      await until(() => existsSync(outClosed), "stdout closed on the writer");
      await until(() => existsSync(errClosed), "stderr closed on the writer");
    } finally {
      // Stops the fake diarizer even if the test failed before its abort.
      controller.abort();
      // Only the writer this test started, by its own pid.
      try {
        if (writer !== undefined) process.kill(writer, "SIGKILL");
      } catch {
        // Already gone.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
