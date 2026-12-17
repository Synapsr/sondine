import type { DictationShortcut } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { PlusIcon, XIcon } from "@sondine/ui/icon";
import { useHeldKeyCodes, useHotkeyRecorder } from "@tanstack/react-hotkeys";
import { useEffect, useRef } from "react";
import { m } from "../../paraglide/messages.js";
import { chordLabel, chordOf, ON_ROW_HOVER, soloKeyOf } from "./dictate-shortcut";

// The dictation's shortcuts recorded the way Hex does (ADR 056): click,
// press. TanStack Hotkeys records a chord (⎋ cancels, ⌫ clears); a modifier
// pressed and let go alone (⌥ droite) is read from the keys it holds. Fn
// never reaches the window, so it has its own button while recording.

type Chord = Extract<DictationShortcut, { kind: "chord" }>;

const KEY_LABELS = {
  fn: () => m.settings_dictate_key_fn(),
  "left-option": () => m.settings_dictate_key_left_option(),
  "right-option": () => m.settings_dictate_key_right_option(),
  "right-command": () => m.settings_dictate_key_right_command(),
  "right-shift": () => m.settings_dictate_key_right_shift(),
  "right-control": () => m.settings_dictate_key_right_control(),
} as const;

/** « ⌃⌥Espace », « ⌥ droite ». */
export function shortcutLabel(shortcut: DictationShortcut): string {
  return shortcut.kind === "chord"
    ? chordLabel(shortcut, m.settings_dictate_key_space())
    : KEY_LABELS[shortcut.key]();
}

export function ShortcutRecorder(
  props:
    | {
        /** The dictation's: a chord or one key alone. */
        readonly kind: "dictation";
        readonly label: string;
        readonly value: DictationShortcut;
        readonly onChange: (next: DictationShortcut) => void;
      }
    | {
        /** One more of the dictation's: a « + » alone, at the row's hover. */
        readonly kind: "add";
        readonly label: string;
        readonly onChange: (next: DictationShortcut) => void;
      }
    | {
        /** « Recoller »: a chord, or none. */
        readonly kind: "chord";
        readonly label: string;
        readonly value: Chord | null;
        readonly onChange: (next: Chord | null) => void;
      },
) {
  const recorded = useRef<Chord | null>(null);
  const recorder = useHotkeyRecorder({
    platform: "mac",
    recordBy: "code",
    ignoreInputs: false,
    validate: (_hotkey, context) => {
      recorded.current = chordOf(context.event);
      return recorded.current !== null;
    },
    onRecord: () => {
      if (recorded.current !== null) props.onChange(recorded.current);
    },
    ...(props.kind === "chord" ? { onClear: () => props.onChange(null) } : {}),
  });
  const recording = recorder.isRecording;
  const allowsKeys = props.kind !== "chord";
  useSoloKey(recording && allowsKeys, (key) => {
    recorder.stopRecording();
    if (props.kind !== "chord") props.onChange({ kind: "key", key });
  });
  const shown =
    props.kind === "add"
      ? null
      : props.value === null
        ? m.settings_dictate_shortcut_none()
        : shortcutLabel(props.value);
  const toggle = () => (recording ? recorder.cancelRecording() : recorder.startRecording());
  const asked = allowsKeys
    ? m.settings_dictate_shortcut_record_any()
    : m.settings_dictate_shortcut_record();
  return (
    <span className="flex items-center gap-xs">
      {recording && props.kind !== "chord" ? (
        <Button
          variant="ghost"
          onClick={() => {
            recorder.stopRecording();
            props.onChange({ kind: "key", key: "fn" });
          }}
        >
          {m.settings_dictate_key_fn()}
        </Button>
      ) : null}
      {!recording && props.kind === "chord" && props.value !== null ? (
        <Button
          variant="ghost"
          size="icon-s"
          aria-label={m.settings_dictate_shortcut_clear()}
          onClick={() => props.onChange(null)}
        >
          <XIcon />
        </Button>
      ) : null}
      {props.kind === "add" ? (
        // One element while it records, so the focus stays on it.
        <Tooltip disabled={recording}>
          <TooltipTrigger
            variant={recording ? "secondary" : "ghost"}
            size={recording ? "default" : "icon-s"}
            aria-label={props.label}
            aria-pressed={recording}
            onClick={toggle}
            className={recording ? "min-w-[7rem]" : ON_ROW_HOVER}
          >
            {recording ? asked : <PlusIcon />}
          </TooltipTrigger>
          <TooltipPopup>{props.label}</TooltipPopup>
        </Tooltip>
      ) : (
        <Button
          variant="secondary"
          aria-label={props.label}
          aria-pressed={recording}
          onClick={toggle}
          className="min-w-[7rem] font-mono"
        >
          {recording ? asked : shown}
        </Button>
      )}
    </span>
  );
}

/**
 * Calls `onKey` when one modifier that may be held alone is pressed and let
 * go with nothing else: the keys held, as TanStack Hotkeys tracks them.
 */
function useSoloKey(
  active: boolean,
  onKey: (key: NonNullable<ReturnType<typeof soloKeyOf>>) => void,
): void {
  const held = useHeldKeyCodes();
  const candidate = useRef<string | null>(null);
  const callback = useRef(onKey);
  callback.current = onKey;
  const codes = Object.values(held);
  const signature = codes.join(" ");
  useEffect(() => {
    if (!active) {
      candidate.current = null;
      return;
    }
    const now = signature === "" ? [] : signature.split(" ");
    if (now.length === 1) {
      const [code] = now;
      // Another key came with it before: it is not alone any more.
      if (candidate.current === null && code !== undefined && soloKeyOf(code) !== null) {
        candidate.current = code;
      }
      return;
    }
    if (now.length > 1) {
      candidate.current = "";
      return;
    }
    const code = candidate.current;
    candidate.current = null;
    const key = code === null || code === "" ? null : soloKeyOf(code);
    if (key !== null) callback.current(key);
  }, [active, signature]);
}
