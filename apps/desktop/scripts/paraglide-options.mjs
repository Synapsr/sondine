// One set of Paraglide compiler options for the Vite plugin and the
// standalone compile that typecheck runs. Paths are relative to apps/desktop.
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** @type {import("@inlang/paraglide-js").CompilerOptions} */
export const paraglideOptions = {
  project: `${root}project.inlang`,
  outdir: `${root}src/renderer/paraglide`,
  // The user's choice, then the Mac's language main passes to the preload
  // (src/shared/language.ts), then English. Both are defined by
  // src/renderer/i18n/locale.tsx: Paraglide's localStorage strategy would keep
  // the first language found as if the user had chosen it.
  strategy: ["custom-choice", "custom-system", "baseLocale"],
  emitReadme: false,
  emitPrettierIgnore: false,
};
