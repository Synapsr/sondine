import { afterEach, describe, expect, it, vi } from "vitest";
import { copyDocument } from "./copy-document";

// The clipboard is a fake here; the real one is checked in the app (ADR 027).

class FakeItem {
  constructor(readonly types: Record<string, Blob>) {}
}

const fake = (write: () => Promise<void>) => {
  const written: { items: unknown[]; text: string | null } = { items: [], text: null };
  return {
    written,
    clipboard: {
      write: vi.fn(async (items: unknown[]) => {
        await write();
        written.items = items;
      }),
      writeText: vi.fn(async (text: string) => {
        written.text = text;
      }),
    },
  };
};

const document = { text: "**Moi** · 14:39\nBonjour\n", html: "<p><strong>Moi</strong></p>" };

describe("copying a document", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("writes its text and its HTML as one item", async () => {
    vi.stubGlobal("ClipboardItem", FakeItem);
    const { clipboard, written } = fake(async () => {});
    expect(await copyDocument(document, clipboard)).toBe(true);
    const item = written.items[0];
    expect(item).toBeInstanceOf(FakeItem);
    const types = item instanceof FakeItem ? item.types : {};
    expect(Object.keys(types)).toEqual(["text/plain", "text/html"]);
    expect(await types["text/plain"]?.text()).toBe(document.text);
    expect(await types["text/html"]?.text()).toBe(document.html);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("falls back on the text alone when both cannot be written", async () => {
    vi.stubGlobal("ClipboardItem", FakeItem);
    const { clipboard, written } = fake(async () => {
      throw new DOMException("refused", "NotAllowedError");
    });
    expect(await copyDocument(document, clipboard)).toBe(true);
    expect(written.text).toBe(document.text);
  });

  it("falls back on the text alone without ClipboardItem", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    const { clipboard, written } = fake(async () => {});
    expect(await copyDocument(document, clipboard)).toBe(true);
    expect(clipboard.write).not.toHaveBeenCalled();
    expect(written.text).toBe(document.text);
  });

  it("says nothing was copied when nothing was written", async () => {
    vi.stubGlobal("ClipboardItem", FakeItem);
    const { clipboard } = fake(async () => {
      throw new Error("refused");
    });
    clipboard.writeText.mockRejectedValueOnce(new Error("refused too"));
    expect(await copyDocument(document, clipboard)).toBe(false);
  });
});
