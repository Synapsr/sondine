import type { ChatExcerpt } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { CheckIcon } from "@sondine/ui/icon";
import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { orpc } from "../../core/orpc";
import { copyDocument } from "../../lib/copy-document";
import { clock } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import {
  excerptDocument,
  excerptHtml,
  excerptTurns,
  excerptWhen,
  type ExcerptPassage,
} from "../episode/transcript-export";
import type { ExcerptRef } from "./answer-markdown";

// An excerpt an agent named in its answer (ADR 027): the agent points at a
// passage, Sondine writes it from the transcript, word for word, never from
// what the agent typed. Who said what at what time (the clock, as the
// discussion's links), folded past a few turns, « Copier » for the whole of
// it in Markdown and as HTML, and the passage's times opening the
// conversation there. A passage the discussion did not read, or that changed
// since, says so and shows nothing.

/** Turns shown before « Tout afficher ». */
const FOLDED_TURNS = 4;
/** How long « Copié » stays. */
const COPIED_MS = 2_000;

export function AnswerExcerpt({
  passages,
  discussionId,
}: {
  passages: readonly ExcerptRef[];
  discussionId: number;
}) {
  const results = useQueries({
    queries: passages.map((passage) =>
      orpc.chat.excerpt.queryOptions({
        input: {
          discussionId,
          episodeId: passage.episodeId,
          fromMs: passage.fromMs,
          toMs: passage.toMs,
        },
        // Never kept once no card shows it: an erased word does not wait in memory.
        gcTime: 0,
      }),
    ),
  });
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const loading = results.some((result) => result.isPending);
  const shown = passages.map((passage, index) => ({
    passage,
    result: results[index]?.data satisfies ChatExcerpt | undefined,
  }));
  const found = shown.flatMap(({ passage, result }): ExcerptPassage[] =>
    result?.found === true ? [{ title: passage.title, detail: result.detail }] : [],
  );
  const title = passages[0]?.title ?? m.excerpt_title();
  const document = excerptDocument(found, m.excerpt_title());
  const html = excerptHtml(found, m.excerpt_title());
  const turnCount = found.reduce((sum, item) => sum + excerptTurns(item.detail).length, 0);
  const folded = !open && turnCount > FOLDED_TURNS;
  let budget = folded ? FOLDED_TURNS : Number.POSITIVE_INFINITY;

  return (
    <section
      aria-label={title}
      data-slot="answer-excerpt"
      className="flex flex-col gap-s corner-m bg-neutral-2 p-s"
    >
      <div className="flex items-start justify-between gap-s">
        <p className="min-w-0 pt-xxs font-medium">{title}</p>
        {/* Every passage first: a copy never holds part of the excerpt. */}
        {!loading && document === null ? null : (
          <Button
            variant="secondary"
            className="shrink-0"
            disabled={loading || document === null}
            onClick={() =>
              document !== null &&
              html !== null &&
              void copyDocument({ text: document, html }).then((written) => {
                if (written) setCopied(true);
              })
            }
          >
            {copied ? <CheckIcon /> : null}
            {copied ? m.excerpt_copied() : m.excerpt_copy()}
          </Button>
        )}
        <span role="status" className="sr-only">
          {copied ? m.excerpt_copied() : ""}
        </span>
      </div>
      {loading ? (
        <p className="chat-shimmer text-body-s text-cte-text-muted">…</p>
      ) : (
        shown.map(({ passage, result }, index) => {
          if (result?.found !== true) {
            return (
              <p key={index} className="text-body-s text-cte-text-muted">
                {passages.length > 1 && passage.title !== null ? `${passage.title} · ` : ""}
                {m.excerpt_missing()}
              </p>
            );
          }
          const turns = excerptTurns(result.detail);
          const visible = turns.slice(0, Math.max(0, budget));
          budget -= visible.length;
          // Folded, a passage none of whose turns fits yet waits for « Tout afficher ».
          if (visible.length === 0 && folded) return null;
          const when = excerptWhen(result.detail);
          const first = result.detail.segments[0];
          return (
            <div key={index} className="flex flex-col gap-xs">
              {passages.length > 1 && index > 0 && passage.title !== null ? (
                <p className="font-medium">{passage.title}</p>
              ) : null}
              {when === null || first === undefined ? null : (
                <Link
                  to="/episode/$id"
                  params={{ id: String(result.detail.episode.id) }}
                  search={{ t: first.startMs }}
                  className="self-start corner-xs text-body-xs text-cte-text-muted underline underline-offset-4 focus-ring"
                >
                  {when}
                </Link>
              )}
              {visible.length === 0 ? null : (
                <ol className="flex flex-col gap-xs">
                  {visible.map((turn, turnIndex) => (
                    <li key={turnIndex} className="flex flex-col">
                      <span className="flex items-baseline gap-xs">
                        <span className="font-medium">{turn.name}</span>
                        <span className="font-data text-body-xs tabular-nums text-cte-text-muted">
                          {clock(turn.atMs)}
                        </span>
                      </span>
                      <span>{turn.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          );
        })
      )}
      {turnCount > FOLDED_TURNS ? (
        <Button
          variant="ghost"
          className="-ms-s self-start"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? m.excerpt_fold() : m.excerpt_show_all({ count: String(turnCount) })}
        </Button>
      ) : null}
    </section>
  );
}
