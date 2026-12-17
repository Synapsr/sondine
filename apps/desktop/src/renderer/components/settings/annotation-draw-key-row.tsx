import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@sondine/ui/components/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { DRAW_KEY_CHOICES, drawKeyParts } from "../../../shared/draw-key";
import { fnKeyNote } from "./dictate-fn-note";
import { SettingsRow } from "./settings-rows";

// The key held to draw during a recorded call (ADR 065, amended 2026-12-16),
// in Settings ▸ Raccourcis beside the capture key: ⌃ alone by default (Téo's
// choice; Hex draws with ⇧); any modifier alone (either side or one side), Fn, a combination, or
// none. Modifiers only: read from the pointer's events, no permission. Core
// refuses one the dictation or the capture key holds.

const NONE = "none";

/** « ⇧ », « ⌥ droite », « ⌃⌥ ». */
export function drawKeyLabel(value: string): string {
  const parts = drawKeyParts(value);
  if (parts === null) return value;
  return parts
    .map((part) =>
      part.side === "left"
        ? m.settings_annotation_draw_key_left({ key: part.symbol })
        : part.side === "right"
          ? m.settings_annotation_draw_key_right({ key: part.symbol })
          : part.symbol,
    )
    .join(parts.length > 1 && parts.every((part) => part.side === null) ? "" : " ");
}

export function AnnotationDrawKeyRow() {
  const queryClient = useQueryClient();
  const status = useQuery(orpc.annotation.status.queryOptions());
  const set = useMutation(
    orpc.annotation.setDrawKey.mutationOptions({
      onSuccess: (next) => queryClient.setQueryData(orpc.annotation.status.queryKey(), next),
    }),
  );
  if (status.data === undefined || !status.data.enabled) return null;
  const current = status.data.drawKey ?? NONE;
  // Fn held to draw: macOS's own action for it would come too (as for the dictation).
  const fnNote =
    status.data.drawKey?.split("+").includes("fn") === true ? fnKeyNote(status.data.fnKey) : null;
  const items = [
    ...DRAW_KEY_CHOICES.map((value) => ({ value, label: drawKeyLabel(value) })),
    { value: NONE, label: m.settings_annotation_draw_key_none() },
  ];
  return (
    <SettingsRow
      label={m.settings_annotation_draw_key()}
      description={
        set.error === null ? (
          (fnNote ??
          (status.data.zoomScroll
            ? m.settings_annotation_draw_key_zoom()
            : m.settings_annotation_draw_key_detail()))
        ) : (
          <span role="alert" className="text-error">
            {errorMessage(set.error)}
          </span>
        )
      }
      control={
        <Select
          items={items}
          value={current}
          onValueChange={(next) => {
            if (typeof next !== "string" || next === current) return;
            set.mutate({ drawKey: next === NONE ? null : next });
          }}
        >
          <SelectTrigger aria-label={m.settings_annotation_draw_key()}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
