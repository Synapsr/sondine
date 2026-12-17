// « Codex (labo) » (ADR 063): the engines' fake CLI as a second AI provider,
// so a development build can try two providers before the real Codex comes
// confined. Asked for by `SONDINE_DEV_FAKE_PROVIDERS=codex`; never in a
// packaged build, whatever its environment says.

export function devFakeCodex(options: {
  readonly packaged: boolean;
  readonly dev: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}): boolean {
  if (options.packaged || !options.dev) return false;
  const wanted = (options.env["SONDINE_DEV_FAKE_PROVIDERS"] ?? "")
    .split(",")
    .map((id) => id.trim());
  return wanted.includes("codex");
}
