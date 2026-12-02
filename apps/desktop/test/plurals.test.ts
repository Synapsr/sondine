import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { m } from "../src/renderer/paraglide/messages.js";

// French puts 0 with 1 (« 0 mot »), so a singular never writes « 1 »: it
// writes the count it is given.

const variants = (locale: string): [string, string][] => {
  const file = new URL(`../messages/${locale}.json`, import.meta.url);
  type Message = string | readonly { match?: Record<string, string> }[];
  const messages: Record<string, Message> = JSON.parse(readFileSync(file, "utf8"));
  return Object.entries(messages).flatMap(([key, value]): [string, string][] => {
    const one = typeof value === "string" ? undefined : value[0]?.match?.["countPlural=one"];
    return one === undefined ? [] : [[key, one]];
  });
};

describe("French plurals", () => {
  it("never write 1 in the singular, which also says 0", () => {
    const ones = variants("fr");
    expect(ones.length).toBeGreaterThan(0);
    for (const [key, one] of ones)
      expect([key, /(^|[\s·])1(\s|$)/.test(one)]).toEqual([key, false]);
  });

  it("count an empty vocabulary, and none of a kind, in the singular", () => {
    expect(m.settings_summary_words({ count: 0 }, { locale: "fr" })).toBe("0 mot");
    expect(m.settings_summary_words({ count: 1 }, { locale: "fr" })).toBe("1 mot");
    expect(m.settings_summary_words({ count: 3 }, { locale: "fr" })).toBe("3 mots");
    expect(m.settings_summary_zones({ count: 0 }, { locale: "fr" })).toBe("0 zone privée");
    expect(m.settings_summary_words({ count: 0 }, { locale: "en" })).toBe("0 words");
  });
});
