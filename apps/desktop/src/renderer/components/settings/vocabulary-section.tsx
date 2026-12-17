import type { VocabularyEntry } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Input } from "@sondine/ui/components/input";
import { Popover, PopoverPopup, PopoverTrigger } from "@sondine/ui/components/popover";
import { useToastManager } from "@sondine/ui/components/toast";
import { FileIcon, PenIcon, PlusIcon, XIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FocusEvent, type FormEvent } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { popoverFieldClassName } from "../shell/popover-parts";
import { formatHeardAs, parseHeardAs, parseWords } from "./vocabulary-words";

// The Vocabulary (ADR 046), one list for Sondine and its dictation (ADR
// 056), as Hex shows it (Téo, 2026-12-02): a row a word, « Écrire » the
// user's spelling, « Entendu comme » what the engine writes for it (« le
// Qualify, le Califeuil » for « Localify »), the note (which the journal's
// model reads) behind a small button, ✕ to take the word away. A row saves
// when focus leaves it. « Importer… » reads a text file: one word a line,
// « mot, note » for a note. Their People's names count too.

/** How many words the list holds (the Dictée page's « Vocabulaire · 15 mots »). */
export function useVocabularyWordCount(): number | undefined {
  return useQuery(orpc.vocabulary.list.queryOptions({ select: (list) => list.words.length })).data;
}

/** Settings ▸ Vocabulaire. */
export function VocabularySection() {
  return <VocabularyEditor className="max-w-[40rem]" />;
}

interface RowValue {
  readonly word: string;
  readonly heardAs: string[];
  readonly note: string | null;
}

/** The editor, in Settings or in a dialog. */
export function VocabularyEditor({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const list = useQuery(orpc.vocabulary.list.queryOptions());
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.vocabulary.key() });
  const onError = (error: unknown) => toasts.add({ title: errorMessage(error) });
  const add = useMutation(orpc.vocabulary.add.mutationOptions({ onError }));
  const update = useMutation(
    orpc.vocabulary.update.mutationOptions({ onSettled: refresh, onError }),
  );
  const remove = useMutation(
    orpc.vocabulary.remove.mutationOptions({ onSuccess: refresh, onError }),
  );
  const [drafts, setDrafts] = useState<number[]>([]);
  const nextDraft = useRef(0);
  const file = useRef<HTMLInputElement>(null);
  const data = list.data;
  if (data === undefined) return null;
  const dropDraft = (draft: number) => setDrafts((all) => all.filter((other) => other !== draft));
  const importWords = async (content: string) => {
    const known = new Set(data.words.map((entry) => entry.word.toLocaleLowerCase()));
    const fresh = parseWords(content).filter(({ word }) => !known.has(word.toLocaleLowerCase()));
    for (const entry of fresh) await add.mutateAsync(entry).catch(() => undefined);
    await refresh();
  };
  return (
    <div className={cn("flex flex-col gap-s", className)}>
      <p className="text-body-s text-cte-text-muted">{m.vocabulary_intro()}</p>
      <div
        role="table"
        aria-label={m.settings_vocabulary_title()}
        className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-x-xs gap-y-xxs"
      >
        <div role="row" className="contents">
          <span role="columnheader" className="px-xs text-body-xs text-cte-text-muted">
            {m.vocabulary_spell_as()}
          </span>
          <span role="columnheader" className="px-xs text-body-xs text-cte-text-muted">
            {m.vocabulary_heard_as()}
          </span>
          <span />
        </div>
        {data.words.map((entry) => (
          <WordRow
            key={`${entry.id}:${entry.word}:${entry.note ?? ""}:${entry.heardAs.join("\n")}`}
            entry={entry}
            onSave={(value) =>
              update
                .mutateAsync({ id: entry.id, ...value })
                .then(() => true)
                .catch(() => false)
            }
            onRemove={() => remove.mutate({ id: entry.id })}
          />
        ))}
        {drafts.map((draft) => (
          <WordRow
            key={`draft:${draft}`}
            entry={null}
            onSave={(value) =>
              add
                .mutateAsync(value)
                .then(async () => {
                  dropDraft(draft);
                  await refresh();
                  return true;
                })
                .catch(() => false)
            }
            onRemove={() => dropDraft(draft)}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-xs">
        <Button
          variant="ghost"
          onClick={() => {
            nextDraft.current += 1;
            setDrafts((all) => [...all, nextDraft.current]);
          }}
        >
          <PlusIcon />
          {m.vocabulary_add_word()}
        </Button>
        <Button variant="ghost" onClick={() => file.current?.click()}>
          <FileIcon />
          {m.vocabulary_import()}
        </Button>
        <input
          ref={file}
          type="file"
          accept=".txt,.csv,text/plain,text/csv"
          className="hidden"
          onChange={(event) => {
            const chosen = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (chosen === undefined) return;
            void chosen.text().then(importWords);
          }}
        />
      </div>
      <p className="text-body-xs text-cte-text-muted">
        {data.people.length === 0 ? null : m.vocabulary_people_also()}
        {data.people.length === 0 || data.modelReads ? null : " "}
        {data.modelReads ? null : m.vocabulary_no_model()}
      </p>
    </div>
  );
}

/**
 * One word: « Écrire », « Entendu comme », its note behind a button, ✕.
 * Saves when focus leaves the row (or on Return), if something changed; a
 * new row (`entry` null) once it has a word.
 */
function WordRow({
  entry,
  onSave,
  onRemove,
}: {
  entry: VocabularyEntry | null;
  onSave: (value: RowValue) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [word, setWord] = useState(entry?.word ?? "");
  const [heard, setHeard] = useState(formatHeardAs(entry?.heardAs ?? []));
  const [note, setNote] = useState(entry?.note ?? "");
  const [noteOpen, setNoteOpen] = useState(false);
  const saving = useRef(false);
  const label = word.trim() === "" ? m.vocabulary_new_word() : word.trim();
  const save = (nextNote = note) => {
    const value: RowValue = {
      word: word.trim(),
      heardAs: parseHeardAs(heard, word),
      note: nextNote.trim() === "" ? null : nextNote.trim(),
    };
    const same =
      entry !== null &&
      value.word === entry.word &&
      value.note === entry.note &&
      formatHeardAs(value.heardAs) === formatHeardAs(entry.heardAs);
    if (value.word === "" || same || saving.current) return;
    saving.current = true;
    void onSave(value).then((saved) => {
      saving.current = false;
      if (saved) setHeard(formatHeardAs(value.heardAs));
    });
  };
  const leave = (event: FocusEvent<HTMLFormElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    // The note's popover holds focus while it is open; it saves when it closes.
    if (noteOpen) return;
    save();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save();
  };
  return (
    <form role="row" onSubmit={submit} onBlur={leave} className="contents">
      <span role="cell">
        <Input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- « Ajouter un mot » asked for this field.
          autoFocus={entry === null}
          aria-label={
            entry === null ? m.vocabulary_new_word() : m.vocabulary_word_of({ word: label })
          }
          placeholder={m.vocabulary_word_label()}
          value={word}
          maxLength={60}
          onChange={(event) => setWord(event.target.value)}
          className="font-medium"
        />
      </span>
      <span role="cell">
        <Input
          aria-label={m.vocabulary_heard_as_of({ word: label })}
          placeholder={m.vocabulary_heard_as_placeholder()}
          value={heard}
          maxLength={1100}
          onChange={(event) => setHeard(event.target.value)}
        />
      </span>
      <span role="cell" className="flex items-center">
        <Popover
          open={noteOpen}
          onOpenChange={(open) => {
            setNoteOpen(open);
            if (!open) save();
          }}
        >
          <PopoverTrigger
            variant="ghost"
            size="icon-s"
            aria-label={m.vocabulary_note_of({ word: label })}
            className={note.trim() === "" ? "text-cte-text-muted" : "text-cte-text"}
          >
            <PenIcon />
          </PopoverTrigger>
          <PopoverPopup align="end" className="w-[18rem] p-xs">
            <input
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the button asked for this field.
              autoFocus
              aria-label={m.vocabulary_note_of({ word: label })}
              placeholder={m.vocabulary_note_placeholder()}
              value={note}
              maxLength={200}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                setNoteOpen(false);
                save(event.currentTarget.value);
              }}
              className={popoverFieldClassName}
            />
          </PopoverPopup>
        </Popover>
        <Button
          variant="ghost"
          size="icon-s"
          aria-label={m.vocabulary_remove({ word: label })}
          onClick={onRemove}
          className="text-cte-text-muted"
        >
          <XIcon />
        </Button>
        <button type="submit" className="hidden" tabIndex={-1} aria-hidden />
      </span>
    </form>
  );
}
