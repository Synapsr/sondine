import { ORPCError } from "@orpc/client";
import type { ContextAddResult } from "@sondine/api";
import { describe, expect, it, vi } from "vitest";
import { addFromNotch, notchFeedback, type NotchContextClient } from "./notch-context";

const result = (itemIds: number[], refused: ContextAddResult["refused"] = []) => ({
  itemIds,
  refused,
});

describe("what the island says after a drop or ⌘V (ADR 053)", () => {
  it("counts what was added, and what was not", () => {
    expect(notchFeedback(result([4]), 0, "fr")).toEqual({
      text: "Ajouté à la conversation",
      ok: true,
    });
    expect(notchFeedback(result([4, 5, 6]), 0, "en")).toEqual({
      text: "3 items added to the conversation",
      ok: true,
    });
    expect(
      notchFeedback(result([4], [{ name: "a.mov", problem: "too-large" }]), 1, "fr").text,
    ).toBe("1 élément sur 3 ajouté");
    expect(notchFeedback(result([4, 5], [{ name: null, problem: "empty" }]), 0, "en").text).toBe(
      "2 of 3 items added",
    );
  });

  it("says why nothing was added", () => {
    const refused = (problem: ContextAddResult["refused"][number]["problem"]) =>
      notchFeedback(result([], [{ name: "a", problem }]), 0, "fr");
    expect(refused("too-large")).toEqual({
      text: "Fichier trop volumineux (1 Go au plus)",
      ok: false,
    });
    expect(refused("unreadable").text).toBe("Ce fichier ne peut pas être lu");
    expect(refused("disk-full").text).toBe("Plus assez d’espace sur le disque");
    expect(refused("too-many").text).toBe("20 fichiers au plus à la fois");
    expect(refused("too-long").text).toBe("Texte trop long");
    expect(refused("empty").text).toBe("Presse-papiers vide");
    expect(notchFeedback(result([]), 0, "fr").text).toBe("Presse-papiers vide");
    // Only files the helper left out.
    expect(notchFeedback(result([]), 4, "en").text).toBe("20 files at most at a time");
    expect(notchFeedback("gone", 0, "fr")).toEqual({
      text: "Aucune conversation en cours",
      ok: false,
    });
    expect(notchFeedback(null, 0, "en")).toEqual({ text: "Nothing was added", ok: false });
  });
});

describe("adding from the island", () => {
  const client = (): NotchContextClient => ({
    add: vi.fn(async () => result([1, 2])),
    paste: vi.fn(async () => result([1])),
  });
  const quiet = () => undefined;

  it("gives the dropped files' paths, or the link, to the call's recording", async () => {
    const one = client();
    await addFromNotch(
      one,
      31,
      { kind: "drop", paths: ["/a.pdf", "/b.png"], link: null, more: 0 },
      "fr",
      quiet,
    );
    await addFromNotch(
      one,
      31,
      { kind: "drop", paths: [], link: "https://example.com/", more: 0 },
      "fr",
      quiet,
    );
    expect(one.add).toHaveBeenNthCalledWith(1, { episodeId: 31, paths: ["/a.pdf", "/b.png"] });
    expect(one.add).toHaveBeenNthCalledWith(2, { episodeId: 31, text: "https://example.com/" });
  });

  it("reads the clipboard through core on ⌘V, as on the window", async () => {
    const one = client();
    expect(await addFromNotch(one, 31, { kind: "paste" }, "en", quiet)).toEqual({
      text: "Added to the conversation",
      ok: true,
    });
    expect(one.paste).toHaveBeenCalledWith({ episodeId: 31 });
  });

  it("says the conversation is gone, or that nothing was added, without throwing", async () => {
    const gone = client();
    vi.mocked(gone.paste).mockRejectedValueOnce(new ORPCError("NOT_FOUND"));
    expect(await addFromNotch(gone, 31, { kind: "paste" }, "fr", quiet)).toEqual({
      text: "Aucune conversation en cours",
      ok: false,
    });
    const broken = client();
    const failure = new Error("socket closed");
    vi.mocked(broken.paste).mockRejectedValueOnce(failure);
    const onError = vi.fn();
    expect((await addFromNotch(broken, 31, { kind: "paste" }, "fr", onError)).text).toBe(
      "Rien n’a été ajouté",
    );
    expect(onError).toHaveBeenCalledWith(failure);
    expect((await addFromNotch(null, 31, { kind: "paste" }, "fr", quiet)).ok).toBe(false);
  });

  it("calls nothing for a drop the helper had to leave out entirely", async () => {
    const one = client();
    const flash = await addFromNotch(
      one,
      31,
      { kind: "drop", paths: [], link: null, more: 25 },
      "fr",
      quiet,
    );
    expect(flash).toEqual({ text: "20 fichiers au plus à la fois", ok: false });
    expect(one.add).not.toHaveBeenCalled();
  });
});
