import { ORPCError } from "@orpc/client";
import type { ContextAddInput, ContextAddResult, ContextTargetInput } from "@sondine/api";
import { m } from "../renderer/paraglide/messages.js";

// Files dropped on the island, and ⌘V while the pointer rests on it (ADR 053),
// go to the call's recording through the procedures a drop or ⌘V on the
// window calls (ADR 024): `context.add` with the files' paths, which core
// reads, and `context.paste`, for which core asks main for the clipboard.
// The island then says how it went, a moment.

/** What the island was given: files or a link dropped, or ⌘V. */
export type NotchGift =
  | {
      readonly kind: "drop";
      readonly paths: readonly string[];
      readonly link: string | null;
      /** Files the helper left out (over 20, or a path too long): refused. */
      readonly more: number;
    }
  | { readonly kind: "paste" };

/**
 * Where it goes: the call's recording; `gone` when the island shows none any
 * more; `moved` when it was given on a view of another recording than the
 * one it shows now (the call changed meanwhile).
 */
export type NotchTarget = { readonly episodeId: number } | "gone" | "moved";

/** What the island says after it. */
export interface NotchFlash {
  readonly text: string;
  /** Something was added. */
  readonly ok: boolean;
}

/** The procedures it calls, as core's client has them. */
export interface NotchContextClient {
  add(input: ContextAddInput): Promise<ContextAddResult>;
  paste(input: ContextTargetInput): Promise<ContextAddResult>;
}

type Locale = "en" | "fr";

/** Adds what the island was given to the call's recording, and says how it went. */
export async function addFromNotch(
  client: NotchContextClient | null,
  target: NotchTarget,
  gift: NotchGift,
  locale: Locale,
  onError: (error: unknown) => void,
): Promise<NotchFlash> {
  const more = gift.kind === "drop" ? gift.more : 0;
  if (typeof target === "string") return notchFeedback(target, more, locale);
  const { episodeId } = target;
  if (client === null) return notchFeedback(null, more, locale);
  if (gift.kind === "drop" && gift.paths.length === 0 && gift.link === null) {
    return notchFeedback({ itemIds: [], refused: [] }, more, locale);
  }
  try {
    const result =
      gift.kind === "paste"
        ? await client.paste({ episodeId })
        : await client.add({
            episodeId,
            ...(gift.paths.length > 0 ? { paths: [...gift.paths] } : {}),
            ...(gift.link === null ? {} : { text: gift.link }),
          });
    return notchFeedback(result, more, locale);
  } catch (error) {
    // Deleted or changed meanwhile: there is no conversation to add to any more.
    if (error instanceof ORPCError && error.code === "NOT_FOUND") {
      return notchFeedback("gone", more, locale);
    }
    onError(error);
    return notchFeedback(null, more, locale);
  }
}

/**
 * What the island says: what was added, else why nothing was; `gone` when
 * the conversation is no longer there, `moved` when the island shows another
 * one now, null when core did not answer.
 */
export function notchFeedback(
  result: ContextAddResult | "gone" | "moved" | null,
  more: number,
  locale: Locale,
): NotchFlash {
  const options = { locale };
  if (result === null) return { text: m.tray_paste_failed({}, options), ok: false };
  if (result === "gone") return { text: m.tray_paste_none({}, options), ok: false };
  if (result === "moved") return { text: m.notch_context_moved({}, options), ok: false };
  const added = result.itemIds.length;
  const refused = result.refused.length + more;
  if (added > 0) {
    return {
      text:
        refused === 0
          ? m.notch_context_added({ count: added }, options)
          : m.notch_context_partial({ added, total: added + refused }, options),
      ok: true,
    };
  }
  // Only files the helper left out: their paths were too long to send (over
  // 20 valid ones, the first 20 go, so something is added).
  const problem = result.refused[0]?.problem ?? (more > 0 ? "unreadable" : null);
  const text = (() => {
    switch (problem) {
      case null:
      case "empty":
        return m.tray_paste_empty({}, options);
      case "too-large":
        return m.notch_context_too_large({}, options);
      case "unreadable":
        return m.notch_context_unreadable({}, options);
      case "disk-full":
        return m.notch_context_disk_full({}, options);
      case "too-many":
        return m.notch_context_too_many({}, options);
      case "too-long":
        return m.notch_context_too_long({}, options);
    }
  })();
  return { text, ok: false };
}
