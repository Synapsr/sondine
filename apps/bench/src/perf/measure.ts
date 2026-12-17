import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

// Micro-benchmarks of Sondine's own code on inputs made here: each case runs
// a few times to warm up, then `runs` times; its median and 95th percentile
// are what count. Numbers only, nothing of anyone's.

export interface PerfCase {
  readonly name: string;
  /** Builds the input once, outside the measure; returns the work to time. */
  readonly prepare: () => () => unknown;
}

export interface PerfResult {
  readonly name: string;
  readonly runs: number;
  readonly medianMs: number;
  readonly p95Ms: number;
}

const quantile = (sorted: readonly number[], q: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN;

export function measure(cases: readonly PerfCase[], runs: number, only?: string): PerfResult[] {
  const results: PerfResult[] = [];
  let sink = 0;
  for (const test of cases) {
    if (only !== undefined && !test.name.includes(only)) continue;
    const work = test.prepare();
    for (let warm = 0; warm < Math.min(5, runs); warm++) if (work() !== undefined) sink += 1;
    const times: number[] = [];
    for (let run = 0; run < runs; run++) {
      const start = performance.now();
      if (work() !== undefined) sink += 1;
      times.push(performance.now() - start);
    }
    const sorted = times.toSorted((a, b) => a - b);
    results.push({
      name: test.name,
      runs,
      medianMs: Number(quantile(sorted, 0.5).toFixed(4)),
      p95Ms: Number(quantile(sorted, 0.95).toFixed(4)),
    });
  }
  // Keeps the results alive, so no run is optimized away.
  if (sink < 0) console.log(sink);
  return results;
}

export function report(results: readonly PerfResult[], json: string | undefined): void {
  const width = Math.max(...results.map((result) => result.name.length), 4);
  console.log(`${"case".padEnd(width)}  median ms     p95 ms`);
  for (const result of results) {
    console.log(
      `${result.name.padEnd(width)}  ${result.medianMs.toFixed(3).padStart(9)}  ${result.p95Ms.toFixed(3).padStart(9)}`,
    );
  }
  if (json !== undefined) writeFileSync(json, `${JSON.stringify({ results }, null, 2)}\n`);
}
