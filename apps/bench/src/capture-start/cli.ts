import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultResultsDirectory, repoRoot, userPath } from "../paths.ts";
import { resultTable, runBench } from "./run.ts";

export async function captureStartMain(
  command: string | undefined,
  args: readonly string[],
  usageError: (message: string) => Error,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: {
      dir: { type: "string" },
      runs: { type: "string" },
      repeat: { type: "string" },
      helper: { type: "string" },
      "max-load": { type: "string" },
      label: { type: "string" },
      out: { type: "string" },
    },
  });
  if (command !== "run") throw usageError("capture-start run");
  if (positionals.length > 0) throw usageError(`unexpected argument ${positionals[0] ?? ""}`);
  if (values.dir === undefined) throw usageError("capture-start run needs --dir");
  const runs = (values.runs ?? "0,5000,20000").split(",").map(Number);
  if (runs.some((value) => !Number.isInteger(value) || value < 0))
    throw usageError("--runs: whole numbers, separated by commas");
  const repeat = Number(values.repeat ?? "3");
  const maxLoad = Number(values["max-load"] ?? "20");
  if (!Number.isInteger(repeat) || repeat < 1) throw usageError("--repeat: a whole number from 1");
  if (!(maxLoad > 0)) throw usageError("--max-load: a positive number");
  const label = values.label ?? "local";
  if (!/^[\w.-]{1,40}$/.test(label)) throw usageError("--label: letters, digits, . _ - only");
  const helper = userPath(
    values.helper ?? join(repoRoot, "native", ".build", "release", "sondine-audio"),
  );
  if (!existsSync(helper)) throw usageError(`no helper at ${helper}`);
  const results = await runBench({
    helper,
    directory: userPath(values.dir),
    runs,
    repeat,
    maxLoad,
    timeoutMs: 600_000,
  });
  console.log(resultTable(results));
  const directory = values.out === undefined ? defaultResultsDirectory : userPath(values.out);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `capture-start-${label}.json`);
  writeFileSync(path, `${JSON.stringify({ label, results }, null, 2)}\n`);
  console.log(`\nwritten: ${path}`);
  return 0;
}
