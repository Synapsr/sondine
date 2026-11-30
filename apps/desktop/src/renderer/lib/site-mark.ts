import { siteBrand, type EpisodeWebPage } from "@sondine/api";
import type { Brand } from "@sondine/ui/icon";

/**
 * The mark the window shows in place of the browser's icon, embedded in the
 * app (Téo, 2026-11-27): `siteBrand`'s, which a paired iPhone shows too.
 */
export function siteMark(page: EpisodeWebPage | null): Brand | null {
  return siteBrand(page?.site);
}
