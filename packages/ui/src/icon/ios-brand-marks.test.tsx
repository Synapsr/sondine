import { readFile, writeFile, mkdir } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandMark, type Brand } from "./brand-mark";
import { SondineLogo } from "./sondine-logo";

// The iPhone shows the same site marks as the Mac (ADR 009, amendment of
// 2026-11-30): vector images in its asset catalog, written from `BrandMark`'s
// tile with the brand tokens' colors filled in; and Sondine's wordmark, as a
// template the text's color fills. This test fails when they drift;
// `SONDINE_WRITE_IOS_MARKS=1 pnpm --filter @sondine/ui test` writes them.

const catalog = new URL("../../../../apps/ios/Sondine/Assets.xcassets/", import.meta.url);
const tokens = new URL("../styles/tokens.css", import.meta.url);
const BRANDS: readonly Brand[] = ["youtube", "vimeo", "twitch"];

/** The glyphs' licence travels with them (ADR 009): Nucleo, for Sondine only. */
const NOTICE =
  "<!-- Copyright © Nucleo, nucleoapp.com/license: bundled with Sondine only, not to be redistributed. " +
  "Written by packages/ui/src/icon/ios-brand-marks.test.tsx from BrandMark; do not edit. -->\n";

const setName = (brand: Brand) => `Brand${brand.charAt(0).toUpperCase()}${brand.slice(1)}`;

/** A brand token's value from tokens.css. */
function token(css: string, name: string): string {
  const value = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "i").exec(css)?.[1];
  if (value === undefined) throw new Error(`no --${name} in tokens.css`);
  return value;
}

/** The tile as a standalone SVG: the owner's color outside, the inside color within. */
export function iosMark(brand: Brand, css: string): string {
  const markup = renderToStaticMarkup(<BrandMark brand={brand} tile />);
  const owner = token(css, `brand-${brand}`);
  const inside = token(css, "brand-inside");
  const marker = 'class="text-brand-inside"';
  const at = markup.indexOf(marker);
  const [outer, inner] = at === -1 ? [markup, ""] : [markup.slice(0, at), markup.slice(at)];
  const svg = (outer + inner.replaceAll('"currentColor"', `"${inside}"`))
    .replaceAll('"currentColor"', `"${owner}"`)
    .replace('class="fill-brand-inside"', `fill="${inside}"`)
    .replaceAll(` ${marker}`, "")
    .replaceAll(' class="nc-icon-wrapper"', "")
    .replace(/ class="[^"]*"/, "")
    .replace(' width="1em" height="1em"', ' width="32" height="32"')
    .replaceAll(/ (data-slot|data-brand|aria-hidden)="[^"]*"/g, "");
  // The glyph is an <svg> of the tile's own 32 grid: a plain group, which every renderer reads.
  const open =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">';
  const flat = `${open}${svg.slice(open.length).replace(open, "<g>").replace("</svg>", "</g>")}`;
  expect(flat).not.toMatch(/currentColor|class=/);
  expect(flat.match(/<svg/g)).toHaveLength(1);
  return `${NOTICE}${flat}\n`;
}

const contents = (name: string, intent: "original" | "template") =>
  `${JSON.stringify(
    {
      images: [{ filename: `${name}.svg`, idiom: "universal" }],
      info: { author: "xcode", version: 1 },
      properties: {
        "preserves-vector-representation": true,
        "template-rendering-intent": intent,
      },
    },
    null,
    2,
  )}\n`;

/** Writes the image set when asked, and checks it holds exactly these files. */
async function imageSet(name: string, files: Readonly<Record<string, string>>) {
  const folder = new URL(`${name}.imageset/`, catalog);
  for (const [file, text] of Object.entries(files)) {
    const url = new URL(file, folder);
    if (process.env["SONDINE_WRITE_IOS_MARKS"] === "1") {
      await mkdir(folder, { recursive: true });
      await writeFile(url, text);
    }
    expect(await readFile(url, "utf8"), `${name}: ${file}`).toBe(text);
  }
}

/** The wordmark in black: the app tints it with the text's color. */
export function iosWordmark(): string {
  const svg = renderToStaticMarkup(<SondineLogo />)
    .replace(' fill="currentColor"', ' fill="#000000"')
    .replace(' role="img" aria-label="Sondine"', "")
    .replaceAll(/ data-part="[^"]*"/g, "")
    .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" width="455" height="99" ');
  expect(svg).not.toMatch(/currentColor|class=|aria-/);
  return `${svg}\n`;
}

describe("the iPhone's site marks (ADR 009)", () => {
  it("are BrandMark's tiles, in the brand tokens' colors", async () => {
    const css = await readFile(tokens, "utf8");
    for (const brand of BRANDS) {
      await imageSet(setName(brand), {
        [`${setName(brand)}.svg`]: iosMark(brand, css),
        "Contents.json": contents(setName(brand), "original"),
      });
    }
  });

  it("include Sondine's wordmark, as on the Mac's welcome", async () => {
    await imageSet("SondineWordmark", {
      "SondineWordmark.svg": iosWordmark(),
      "Contents.json": contents("SondineWordmark", "template"),
    });
  });
});
