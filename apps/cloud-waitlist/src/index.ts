// The Worker's entry (wrangler.toml): the page, and beside it Allo, the app's
// own font file, bundled as bytes (the Data rule) and served at FONT_PATH.
import allo from "../../../packages/ui/src/fonts/AlloRound0.woff2";
import { type Env, handle } from "./worker";

export default {
  fetch: (request: Request, env: Env) => handle(request, env, fetch, allo),
};
