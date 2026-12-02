import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogCornerClose,
  DialogFooter,
  DialogPopup,
  DialogTitle,
} from "@sondine/ui/components/dialog";
import { useToastManager } from "@sondine/ui/components/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { SHOW_VOCABULARY, vocabularyRows } from "./vocabulary-view";

// The Vocabulary at a glance (ADR 046), from a correction's toast: its words
// and notes, the one just learned or added first and marked, the People's
// names under them. It changes nothing but « Ajouter » for a spelling a
// correction taught outside the list; Settings ▸ Vocabulaire manages it all.

/** Mounted once in the shell: the toast's action opens it from any screen. */
export function VocabularyDialogHost() {
  const [marked, setMarked] = useState<readonly string[] | null>(null);
  useEffect(() => {
    const show = (event: Event) => {
      if (event instanceof CustomEvent && Array.isArray(event.detail)) {
        setMarked(event.detail.filter((word): word is string => typeof word === "string"));
      }
    };
    window.addEventListener(SHOW_VOCABULARY, show);
    return () => window.removeEventListener(SHOW_VOCABULARY, show);
  }, []);
  return (
    <Dialog open={marked !== null} onOpenChange={(open) => (open ? undefined : setMarked(null))}>
      <DialogPopup>
        <DialogTitle>{m.settings_vocabulary_title()}</DialogTitle>
        <DialogCornerClose aria-label={m.close()} />
        {marked === null ? null : <VocabularyGlance marked={marked} />}
        <DialogFooter>
          <DialogClose>{m.close()}</DialogClose>
          <ManageButton onGo={() => setMarked(null)} />
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ManageButton({ onGo }: { onGo: () => void }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="secondary"
      onClick={() => {
        onGo();
        void navigate({ to: "/settings/$page", params: { page: "vocabulary" } });
      }}
    >
      {m.vocabulary_manage()}
    </Button>
  );
}

function VocabularyGlance({ marked }: { marked: readonly string[] }) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const list = useQuery(orpc.vocabulary.list.queryOptions());
  const add = useMutation(
    orpc.vocabulary.add.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.vocabulary.key() }),
      onError: (error) => toasts.add({ title: errorMessage(error) }),
    }),
  );
  if (list.data === undefined) return null;
  const { rows, people } = vocabularyRows(list.data, marked);
  return (
    <>
      {rows.length === 0 ? (
        <p className="text-body-s text-cte-text-muted">{m.vocabulary_empty()}</p>
      ) : (
        <ul
          aria-label={m.settings_vocabulary_title()}
          className="-mx-xs flex max-h-[20rem] flex-col overflow-y-auto"
        >
          {rows.map((row) => (
            <li
              key={row.word}
              aria-current={row.marked ? "true" : undefined}
              className={cn(
                "flex items-baseline gap-xs corner-s px-xs py-xxs",
                row.marked && "bg-neutral-3",
              )}
            >
              <span className="font-medium text-cte-text">{row.word}</span>
              <span className="min-w-0 flex-1 truncate text-cte-text-muted">
                {row.learnedOnly ? m.vocabulary_learned_only() : (row.note ?? "")}
              </span>
              {row.learnedOnly ? (
                <Button
                  variant="ghost"
                  isPending={add.isPending && add.variables.word === row.word}
                  onClick={() => add.mutate({ word: row.word })}
                >
                  {m.vocabulary_add()}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {people.length === 0 ? null : (
        <p className="text-body-xs text-cte-text-muted">
          {m.vocabulary_people_label()}{" "}
          {people.map((person, index) => (
            <span key={person.name}>
              {index === 0 ? null : ", "}
              <span className={cn(person.marked && "font-medium text-cte-text")}>
                {person.name}
              </span>
            </span>
          ))}
        </p>
      )}
    </>
  );
}
