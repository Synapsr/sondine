import type { DictationFnKey } from "@sondine/api";
import { m } from "../../paraglide/messages.js";

/**
 * The line under Fn as the shortcut (ADR 056): what macOS does with Fn today,
 * read by core; null once it does nothing, the only setting that leaves Fn to
 * Sondine.
 */
export function fnKeyNote(fnKey: DictationFnKey | null): string | null {
  switch (fnKey) {
    case "nothing":
      return null;
    case "emoji":
      return m.settings_dictate_fn_emoji();
    case "input-source":
      return m.settings_dictate_fn_input_source();
    case "dictation":
      return m.settings_dictate_fn_dictation();
    case null:
      return m.settings_dictate_fn_unknown();
  }
}
