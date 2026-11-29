import type { VocabularyEntry } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Popover, PopoverPopup, PopoverTrigger } from "@sondine/ui/components/popover";
import { Separator } from "@sondine/ui/components/separator";
import { useToastManager } from "@sondine/ui/components/toast";
import { FileIcon, TrashIcon, XIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { popoverFieldClassName, popoverRowClassName } from "../shell/popover-parts";
import { parseWords } from "./vocabulary-words";

// Settings ▸ « Vocabulaire » (ADR 046), as Hex does it (Téo, 2026-11-29): one
// field takes one word or several (a comma or Return between them), the words
// show as chips, × takes one away, a click on one changes it or its note (the
// journal's model reads the note). « Importer… » reads a text file: one word
// a line, « mot, note » for a note. Their People's names count too.

export function VocabularySection() {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const list = useQuery(orpc.vocabulary.list.queryOptions());
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.vocabulary.key() });
  const onError = (error: unknown) => toasts.add({ title: errorMessage(error) });
  const add = useMutation(orpc.vocabulary.add.mutationOptions({ onError }));
  const update = useMutation(
    orpc.vocabulary.update.mutationOptions({ onSuccess: refresh, onError }),
  );
  const remove = useMutation(
    orpc.vocabulary.remove.mutationOptions({ onSuccess: refresh, onError }),
  );
  const [text, setText] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const data = list.data;
  if (data === undefined) return null;
  const known = new Set(data.words.map((entry) => entry.word.toLocaleLowerCase()));
  const addAll = async (words: { word: string; note: string | null }[]) => {
    const fresh = words.filter(({ word }) => !known.has(word.toLocaleLowerCase()));
    for (const entry of fresh) await add.mutateAsync(entry).catch(() => undefined);
    await refresh();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const words = parseWords(text, false);
    if (words.length === 0) return;
    setText("");
    void addAll(words);
  };
  return (
    <div className="flex max-w-[40rem] flex-col gap-s">
      <p className="text-body-s text-cte-text-muted">{m.vocabulary_intro()}</p>
      <form onSubmit={submit} className="flex items-center gap-xs">
        <input
          aria-label={m.vocabulary_word_label()}
          placeholder={m.vocabulary_field_placeholder()}
          value={text}
          maxLength={2000}
          onChange={(event) => setText(event.target.value)}
          className="min-w-0 flex-1 corner-s bg-neutral-2 px-s py-xs text-body-s text-cte-text placeholder:text-cte-text-muted outline-none ring-[1px] ring-transparent focus:ring-neutral-5"
        />
        <Button
          type="submit"
          variant="secondary"
          isPending={add.isPending}
          disabled={text.trim() === ""}
        >
          {m.vocabulary_add()}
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
            void chosen.text().then((content) => addAll(parseWords(content, true)));
          }}
        />
      </form>
      {data.words.length === 0 ? null : (
        <ul aria-label={m.settings_vocabulary_title()} className="flex flex-wrap gap-xs">
          {data.words.map((entry) => (
            <WordChip
              key={`${entry.id}:${entry.word}:${entry.note ?? ""}`}
              entry={entry}
              onChange={(word, note) => update.mutate({ id: entry.id, word, note })}
              onRemove={() => remove.mutate({ id: entry.id })}
            />
          ))}
        </ul>
      )}
      <p className="text-body-xs text-cte-text-muted">
        {data.people.length === 0 ? null : m.vocabulary_people_also()}
        {data.people.length === 0 || data.modelReads ? null : " "}
        {data.modelReads ? null : m.vocabulary_no_model()}
      </p>
    </div>
  );
}

/** One word: its chip, × to take it away, a click to change it or its note. */
function WordChip({
  entry,
  onChange,
  onRemove,
}: {
  entry: VocabularyEntry;
  onChange: (word: string, note: string | null) => void;
  onRemove: () => void;
}) {
  const [word, setWord] = useState(entry.word);
  const [note, setNote] = useState(entry.note ?? "");
  const save = () => {
    const nextWord = word.trim();
    const nextNote = note.trim() === "" ? null : note.trim();
    if (nextWord === "" || (nextWord === entry.word && nextNote === entry.note)) return;
    onChange(nextWord, nextNote);
  };
  return (
    <li className="flex items-center corner-full bg-neutral-2 ps-s pe-xxs">
      <Popover onOpenChange={(open) => (open ? null : save())}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={m.vocabulary_word_of({ word: entry.word })}
              className="flex items-center gap-xxs corner-xs py-xxs text-body-s focus-ring"
            />
          }
        >
          {entry.word}
          {entry.note === null ? null : (
            <span className="max-w-[10rem] truncate text-cte-text-muted">· {entry.note}</span>
          )}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-[18rem] gap-xs p-xs">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
            className="flex flex-col"
          >
            <input
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the chip asked for this field.
              autoFocus
              aria-label={m.vocabulary_word_label()}
              value={word}
              maxLength={60}
              onChange={(event) => setWord(event.target.value)}
              className={cn(popoverFieldClassName, "font-medium")}
            />
            <Separator decorative />
            <input
              aria-label={m.vocabulary_note_of({ word: entry.word })}
              placeholder={m.vocabulary_note_placeholder()}
              value={note}
              maxLength={200}
              onChange={(event) => setNote(event.target.value)}
              className={popoverFieldClassName}
            />
            <button type="submit" className="hidden" />
          </form>
          <Separator decorative />
          <button type="button" className={popoverRowClassName} onClick={onRemove}>
            <TrashIcon />
            {m.vocabulary_remove({ word: entry.word })}
          </button>
        </PopoverPopup>
      </Popover>
      <button
        type="button"
        aria-label={m.vocabulary_remove({ word: entry.word })}
        onClick={onRemove}
        className="ms-xxs flex size-[1.25rem] items-center justify-center corner-full text-cte-text-muted control-hover:bg-neutral-4 control-hover:text-cte-text focus-ring"
      >
        <XIcon />
      </button>
    </li>
  );
}
