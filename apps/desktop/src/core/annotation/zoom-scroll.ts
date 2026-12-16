import { execFile } from "node:child_process";

// macOS's Zoom (System Settings ▸ Accessibility ▸ Zoom, « Use scroll gesture
// with modifier keys to zoom »): kept in `com.apple.universalaccess` as
// `closeViewScrollWheelToggle` and `closeViewScrollWheelModifiersInt`, the
// modifiers' flags (⌃ is 262144). Zoom takes those scrolls before any app, so
// sondine-annotate's ⌃ + scroll guard never sees them (ADR 065, the fourth
// review): Settings says so under the draw key. Read through `defaults`, a few
// milliseconds when Settings asks; Sondine never writes it.

const FLAGS: Readonly<Record<string, number>> = {
  shift: 1 << 17,
  control: 1 << 18,
  option: 1 << 19,
  command: 1 << 20,
};

function read(key: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/defaults",
      ["read", "com.apple.universalaccess", key],
      { timeout: 2_000, encoding: "utf8" },
      (error, stdout) => resolve(error === null ? stdout.trim() : null),
    );
  });
}

/**
 * Whether Zoom's scroll gesture uses the draw key's modifiers (`control`,
 * `left-control+option`…): then scrolling with the key held zooms, unseen.
 */
export function zoomScrollMeets(
  drawKey: string,
  toggle: string | null,
  modifiers: string | null,
): boolean {
  if (toggle !== "1") return false;
  // Never written: macOS's own, ⌃.
  const mask =
    modifiers === null || !/^\d+$/u.test(modifiers) ? (FLAGS.control ?? 0) : Number(modifiers);
  const own = drawKey
    .split("+")
    .map((part) => part.replace(/^(left|right)-/u, ""))
    .reduce((flags, part) => flags | (FLAGS[part] ?? 0), 0);
  return own !== 0 && (mask & own) === mask;
}

export async function readZoomScroll(drawKey: string | null): Promise<boolean> {
  if (drawKey === null) return false;
  const [toggle, modifiers] = await Promise.all([
    read("closeViewScrollWheelToggle"),
    read("closeViewScrollWheelModifiersInt"),
  ]);
  return zoomScrollMeets(drawKey, toggle, modifiers);
}
