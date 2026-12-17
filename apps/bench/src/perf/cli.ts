import { parseArgs } from "node:util";
import { ALGORITHM_CASES } from "./algorithms.ts";
import { measure, report, type PerfCase } from "./measure.ts";

const SUITES: Readonly<Record<string, readonly PerfCase[]>> = {
  algorithms: ALGORITHM_CASES,
};

export function perfMain(
  suite: string | undefined,
  args: readonly string[],
  usageError: (message: string) => Error,
): number {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: { runs: { type: "string" }, only: { type: "string" }, json: { type: "string" } },
  });
  if (positionals.length > 0) throw usageError(`unexpected argument ${positionals[0] ?? ""}`);
  const cases = suite === undefined ? undefined : SUITES[suite];
  if (cases === undefined) {
    throw usageError(`unknown perf suite "${suite ?? ""}" (${Object.keys(SUITES).join(", ")})`);
  }
  const runs = Number(values.runs ?? "30");
  if (!Number.isInteger(runs) || runs <= 0) throw usageError("--runs must be a positive integer");
  report(measure(cases, runs, values.only), values.json);
  return 0;
}
