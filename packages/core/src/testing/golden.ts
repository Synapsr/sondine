import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// Golden digests for rewrites that must keep their output bit for bit: each
// case's result is hashed (every number at full precision, NaN, ±Infinity
// and −0 included), and the hashes made by the code before the rewrite are
// committed next to the test. `SONDINE_GOLDEN=write` writes them again.

function exact(_key: string, value: unknown): unknown {
  if (typeof value === "number")
    return Object.is(value, -0) || !Number.isFinite(value) ? String(value) : value;
  if (
    value instanceof Float64Array ||
    value instanceof Float32Array ||
    value instanceof Int16Array ||
    value instanceof Int32Array ||
    value instanceof Uint8Array ||
    value instanceof Uint16Array
  ) {
    return Array.from(value, (number) => exact("", number));
  }
  if (value instanceof Set) return [...value];
  if (value instanceof Map) return [...value];
  return value;
}

export function digest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value, exact) ?? "undefined")
    .digest("hex")
    .slice(0, 24);
}

/** The committed digests at `path`, or, with `SONDINE_GOLDEN=write`, the ones written now. */
export function golden(
  path: string,
  cases: () => Record<string, unknown>,
): {
  readonly want: Readonly<Record<string, string>>;
  readonly got: Readonly<Record<string, string>>;
} {
  const got = Object.fromEntries(
    Object.entries(cases()).map(([name, value]) => [name, digest(value)]),
  );
  if (process.env["SONDINE_GOLDEN"] === "write")
    writeFileSync(path, `${JSON.stringify(got, null, 2)}\n`);
  const want: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const record: Record<string, string> = {};
  if (typeof want === "object" && want !== null) {
    for (const [name, value] of Object.entries(want))
      if (typeof value === "string") record[name] = value;
  }
  return { want: record, got };
}
