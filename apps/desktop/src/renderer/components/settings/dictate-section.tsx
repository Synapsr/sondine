import type { DictationSettings, DictationShortcut, DictationStatus } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxInputGroup,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from "@sondine/ui/components/combobox";
import { Dialog, DialogCornerClose, DialogPopup, DialogTitle } from "@sondine/ui/components/dialog";
import { Kbd } from "@sondine/ui/components/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "@sondine/ui/components/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@sondine/ui/components/select";
import { Switch } from "@sondine/ui/components/switch";
import { ChevronRightIcon, InfoIcon, XIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { Loading } from "../shell/loading-screen";
import { CleanupRows } from "./dictate-cleanup";
import { dictationLanguages, languageName, ModelChooser, speaks } from "./dictate-models";
import { fnKeyNote } from "./dictate-fn-note";
import { ModeChooser } from "./dictate-modes";
import { ShortcutRecorder, shortcutLabel } from "./dictate-recorder";
import { ON_ROW_HOVER, withShortcut } from "./dictate-shortcut";
import { InfoLabel, SettingsGroup, SettingsRow } from "./settings-rows";
import { useVocabularyWordCount, VocabularyEditor } from "./vocabulary-section";

// Settings ▸ « Dictée » (ADR 056): Sondine's own dictation, laid out as Hex
// lays its settings out (Téo, 2026-12-02): the shortcut and its mode, the
// model for the language spoken, the Vocabulary Sondine shares, then what
// happens to the text. The fewest words; what it does behind « ⓘ ».

/**
 * The microphone's permission, as the helper reads it, and a way to ask:
 * asked when the dictation is turned on, so the first dictation is not cut by
 * macOS's prompt.
 */
function useMicrophone() {
  const status = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true }));
  const request = useMutation(orpc.permissions.request.mutationOptions());
  const state = status.data?.permissions?.microphone.status;
  const granted = state === undefined || state === "granted" || state === "granted-verified";
  return {
    granted,
    request: () => request.mutate({ kind: "microphone" }),
    pending: request.isPending,
  };
}

export function DictateSection() {
  const queryClient = useQueryClient();
  const microphone = useMicrophone();
  const status = useQuery({
    ...orpc.dictation.status.queryOptions(),
    // `sondine-dictation` says its key and permissions as they change, often
    // while System Settings is in front: read again while the page is open.
    refetchInterval: 2_000,
    refetchIntervalInBackground: true,
    // Back from System Settings ▸ Keyboard: Fn's action, read again at once.
    refetchOnWindowFocus: "always",
  });
  const set = useMutation(
    orpc.dictation.setSettings.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.dictation.status.queryKey(), data),
    }),
  );
  if (status.data === undefined) {
    return status.isError ? (
      <p role="alert" className="text-error">
        {errorMessage(status.error)}
      </p>
    ) : (
      <Loading />
    );
  }
  const current = status.data;
  const settings = current.settings;
  const save = (patch: Partial<DictationSettings>) => set.mutate({ ...settings, ...patch });
  return (
    <div className="flex max-w-[40rem] flex-col gap-l">
      <SettingsGroup>
        <SettingsRow
          label={
            <span className="flex items-center gap-xs">
              {m.settings_dictate_switch()}
              <About />
            </span>
          }
          description={
            set.error === null ? undefined : (
              <span role="alert" className="text-error">
                {errorMessage(set.error)}
              </span>
            )
          }
          control={
            <Switch
              aria-label={m.settings_dictate_switch()}
              checked={settings.enabled}
              disabled={set.isPending}
              onCheckedChange={(enabled) => {
                save({ enabled });
                if (enabled && !microphone.granted) microphone.request();
              }}
            />
          }
        />
        {settings.enabled ? <Permissions status={current} microphone={microphone} /> : null}
      </SettingsGroup>
      {settings.enabled ? (
        <>
          <SettingsGroup>
            <ShortcutRow status={current} save={save} />
            <SettingsRow
              anchor="dictate-mode"
              label={m.settings_dictate_mode()}
              control={
                <ModeChooser
                  value={settings.mode}
                  keyLabel={settings.shortcuts.map(shortcutLabel)[0] ?? ""}
                  oneKey={settings.shortcuts.every((shortcut) => shortcut.kind === "key")}
                  onChange={(mode) => save({ mode })}
                />
              }
            />
            <SettingsRow
              anchor="dictate-escape"
              label={
                <InfoLabel info={m.settings_dictate_escape_info()}>
                  {/* The key as printed on a Mac keyboard (Téo, 2026-12-10): ⎋ read as an arrow. */}
                  <span>
                    {m.settings_dictate_escape_hold()} <Kbd>esc</Kbd>{" "}
                    {m.settings_dictate_escape_cancel()}
                  </span>
                </InfoLabel>
              }
              control={
                <Choice
                  label={m.settings_dictate_escape()}
                  value={String(settings.escapeHoldMs)}
                  items={ESCAPE_HOLDS.map((ms) => ({ value: String(ms), label: seconds(ms) }))}
                  onChange={(value) => {
                    const escapeHoldMs = ESCAPE_HOLDS.find((ms) => String(ms) === value);
                    if (escapeHoldMs !== undefined) save({ escapeHoldMs });
                  }}
                />
              }
            />
            <SettingsRow
              anchor="dictate-model"
              label={m.settings_dictate_model()}
              control={<ModelChooser status={current} onUse={(model) => save({ model })} />}
            />
            <LanguageRow status={current} save={save} />
            <VocabularyRow />
            <SettingsRow
              anchor="dictate-sounds"
              label={m.settings_dictate_sounds()}
              control={
                <Switch
                  aria-label={m.settings_dictate_sounds()}
                  checked={settings.sounds}
                  onCheckedChange={(sounds) => save({ sounds })}
                />
              }
            />
          </SettingsGroup>
          <SettingsGroup title={m.settings_dictate_output_title()}>
            <SettingsRow
              anchor="dictate-output"
              label={m.settings_dictate_output()}
              control={
                <Choice
                  label={m.settings_dictate_output()}
                  value={settings.output}
                  items={[
                    { value: "paste", label: m.settings_dictate_output_paste() },
                    { value: "copy", label: m.settings_dictate_output_copy() },
                  ]}
                  onChange={(output) => save({ output })}
                />
              }
            />
            <CleanupRows status={current} save={save} />
            <SettingsRow
              anchor="dictate-paste-last"
              label={m.tray_dictate_paste_last()}
              description={
                current.native?.pasteLast === "taken" || current.native?.pasteLast === "refused" ? (
                  <span role="alert" className="text-error">
                    {m.settings_dictate_shortcut_taken()}
                  </span>
                ) : undefined
              }
              control={
                <ShortcutRecorder
                  kind="chord"
                  label={m.tray_dictate_paste_last()}
                  value={settings.pasteLast}
                  onChange={(pasteLast) => save({ pasteLast })}
                />
              }
            />
          </SettingsGroup>
        </>
      ) : null}
    </div>
  );
}

function About() {
  return (
    <Popover>
      <PopoverTrigger variant="ghost" size="icon-s" aria-label={m.settings_dictate_about_label()}>
        <InfoIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" className="text-body-s">
        {m.settings_dictate_about()}
      </PopoverPopup>
    </Popover>
  );
}

/** How long esc may be held to cancel: a second by default. */
const ESCAPE_HOLDS = [
  500, 1000, 2000, 3000,
] as const satisfies readonly DictationSettings["escapeHoldMs"][];

/** « 0,5 s », « 1 s »… */
function seconds(ms: number): string {
  return `${new Intl.NumberFormat(getLocale()).format(ms / 1000)} s`;
}

function Choice<V extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: V;
  items: readonly { readonly value: V; readonly label: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => {
        const found = items.find((item) => item.value === next);
        if (found !== undefined) onChange(found.value);
      }}
    >
      <SelectTrigger aria-label={label}>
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
  );
}

/** At most four: Fn, right ⌥, a chord… */
const SHORTCUTS_MAX = 4;

function ShortcutRow({
  status,
  save,
}: {
  status: DictationStatus;
  save: (patch: Partial<DictationSettings>) => void;
}) {
  const { shortcuts } = status.settings;
  const [listedTwice, setListedTwice] = useState(false);
  const openKeyboard = useMutation(orpc.dictation.openKeyboardSettings.mutationOptions());
  const hasFn = shortcuts.some((shortcut) => shortcut.kind === "key" && shortcut.key === "fn");
  const fnNote = hasFn ? fnKeyNote(status.fnKey) : null;
  const put = (next: DictationShortcut, index: number) => {
    const listed = withShortcut(shortcuts, next, index);
    setListedTwice(listed === null);
    if (listed !== null) save({ shortcuts: listed });
  };
  return (
    <SettingsRow
      anchor="dictate-shortcut"
      // Minimal (Téo, 2026-12-06): one key, as for nearly everyone, keeps
      // the row's height; the + and the crosses show at the row's hover or
      // focus; the name on the first key, not in the stack's middle.
      className="group/shortcuts"
      align="start"
      label={shortcuts.length > 1 ? m.settings_dictate_shortcuts() : m.settings_dictate_shortcut()}
      description={
        listedTwice ? (
          <span role="alert" className="text-error">
            {m.settings_dictate_shortcut_listed()}
          </span>
        ) : fnNote !== null ? (
          <span className="flex flex-wrap items-center gap-xs">
            {fnNote}
            <Button variant="ghost" onClick={() => openKeyboard.mutate({})}>
              {m.settings_dictate_fn_open()}
            </Button>
          </span>
        ) : undefined
      }
      control={
        <span className="flex flex-col items-end gap-xs">
          {shortcuts.map((shortcut, index) => {
            const native = status.native?.shortcuts[index];
            const label = shortcutLabel(shortcut);
            const last = index === shortcuts.length - 1;
            return (
              <span key={label} className="flex items-center gap-xs">
                {native === "taken" || native === "refused" ? (
                  <span role="alert" className="text-body-s text-error">
                    {m.settings_dictate_shortcut_taken()}
                  </span>
                ) : null}
                {last && shortcuts.length < SHORTCUTS_MAX ? (
                  <ShortcutRecorder
                    kind="add"
                    label={m.settings_dictate_shortcut_add()}
                    onChange={(next) => put(next, shortcuts.length)}
                  />
                ) : null}
                {shortcuts.length > 1 ? (
                  <Button
                    variant="ghost"
                    size="icon-s"
                    aria-label={m.settings_dictate_shortcut_remove({ shortcut: label })}
                    className={ON_ROW_HOVER}
                    onClick={() => {
                      setListedTwice(false);
                      save({ shortcuts: shortcuts.filter((_, at) => at !== index) });
                    }}
                  >
                    <XIcon />
                  </Button>
                ) : null}
                <ShortcutRecorder
                  kind="dictation"
                  label={m.settings_dictate_shortcut()}
                  value={shortcut}
                  onChange={(next) => put(next, index)}
                />
              </span>
            );
          })}
        </span>
      }
    />
  );
}

function LanguageRow({
  status,
  save,
}: {
  status: DictationStatus;
  save: (patch: Partial<DictationSettings>) => void;
}) {
  const { language, model } = status.settings;
  const used = status.models.find((entry) => entry.artifactId === model);
  return (
    <SettingsRow
      anchor="dictate-language"
      label={m.settings_dictate_language()}
      description={
        used === undefined || speaks(used, language)
          ? undefined
          : m.settings_dictate_language_unspoken({ language: languageName(language, true) })
      }
      control={
        <LanguageChoice
          models={status.models}
          value={language}
          onChange={(next) => save({ language: next })}
        />
      }
    />
  );
}

interface LanguageItem {
  readonly value: string;
  readonly label: string;
}

/**
 * « Automatique », then every language a model takes, by name: typed to be
 * found among about a hundred, and opening below the row.
 */
function LanguageChoice({
  models,
  value,
  onChange,
}: {
  models: DictationStatus["models"];
  value: string;
  onChange: (language: string) => void;
}) {
  const items: LanguageItem[] = [
    { value: "auto", label: m.settings_dictate_language_auto() },
    ...dictationLanguages(models).map((tag) => ({ value: tag, label: languageName(tag) })),
  ];
  const selected = items.find((item) => item.value === value) ?? items[0] ?? null;
  return (
    <div className="w-[12rem]">
      <Combobox
        items={items}
        value={selected}
        itemToStringLabel={(item: LanguageItem) => item.label}
        isItemEqualToValue={(item: LanguageItem, other: LanguageItem) => item.value === other.value}
        onValueChange={(item: LanguageItem | null) => {
          if (item !== null) onChange(item.value);
        }}
      >
        <ComboboxInputGroup>
          <ComboboxInput aria-label={m.settings_dictate_language()} />
          <ComboboxTrigger aria-label={m.settings_dictate_language()} />
        </ComboboxInputGroup>
        <ComboboxPopup collisionAvoidance={{ side: "none" }} className="max-h-[14rem]">
          <ComboboxEmpty>{m.settings_dictate_language_none()}</ComboboxEmpty>
          <ComboboxList>
            {(item: LanguageItem) => (
              <ComboboxItem key={item.value} value={item}>
                {item.label}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  );
}

/** The Vocabulary Sondine and its dictation share (ADR 046), in a dialog. */
function VocabularyRow() {
  const [open, setOpen] = useState(false);
  const count = useVocabularyWordCount() ?? 0;
  return (
    <SettingsRow
      label={m.settings_dictate_vocabulary()}
      control={
        <Dialog open={open} onOpenChange={setOpen}>
          <Button variant="ghost" onClick={() => setOpen(true)}>
            {m.settings_dictate_vocabulary_count({ count })}
            <ChevronRightIcon />
          </Button>
          <DialogPopup className="w-[min(44rem,calc(100vw-var(--space-xl)))]">
            <DialogCornerClose aria-label={m.settings_dictate_close()} />
            <DialogTitle>{m.settings_dictate_vocabulary()}</DialogTitle>
            <VocabularyEditor />
          </DialogPopup>
        </Dialog>
      }
    />
  );
}

function Permissions({
  status,
  microphone,
}: {
  status: DictationStatus;
  microphone: ReturnType<typeof useMicrophone>;
}) {
  const queryClient = useQueryClient();
  const request = useMutation(
    orpc.dictation.requestPermission.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.dictation.status.queryKey(), data),
    }),
  );
  const native = status.native;
  if (native === null) {
    return <p className="text-body-s text-cte-text-muted">{m.settings_dictate_not_running()}</p>;
  }
  const rows = [
    {
      which: "accessibility" as const,
      label: m.settings_dictate_permission_accessibility(),
      state: native.permissions.accessibility,
    },
    {
      which: "post-events" as const,
      label: m.settings_dictate_permission_post_events(),
      state: native.permissions.postEvents,
    },
    ...(status.settings.shortcuts.some((shortcut) => shortcut.kind === "key")
      ? [
          {
            which: "listen-events" as const,
            label: m.settings_dictate_permission_listen_events(),
            state: native.permissions.listenEvents,
          },
        ]
      : []),
  ];
  // Granted ones say nothing: only what is missing shows.
  return (
    <>
      {microphone.granted ? null : (
        <SettingsRow
          label={m.permission_microphone()}
          control={
            <Button variant="primary" isPending={microphone.pending} onClick={microphone.request}>
              {m.settings_dictate_permission_allow()}
            </Button>
          }
        />
      )}
      {rows
        .filter((row) => row.state !== "granted")
        .map((row) => (
          <SettingsRow
            key={row.which}
            label={row.label}
            control={
              <Button
                variant="primary"
                isPending={request.isPending}
                onClick={() => request.mutate({ which: row.which })}
              >
                {m.settings_dictate_permission_allow()}
              </Button>
            }
          />
        ))}
    </>
  );
}
