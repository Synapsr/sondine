import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { CheckIcon, CopyIcon } from "@sondine/ui/icon";
import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { orpc } from "../../core/orpc";
import { copyDocument } from "../../lib/copy-document";
import { m } from "../../paraglide/messages.js";
import type { ExcerptRef } from "./answer-markdown";
import { answerDocument, answerExcerpts, answerHtml, samePassage } from "./answer-copy";

// « Copier la réponse » (Téo, 2026-12-23: « de façon très légère, un peu
// comme toutes les autres applications »): an icon alone, muted, at the foot
// of an agent's answer. Always shown under the last answer; under the others
// on pointing at the answer or on keyboard focus, in a place kept for it so
// nothing moves. It copies the answer as answer-copy.ts writes it, its
// Markdown and its HTML, once every excerpt it names has arrived; ✓ for two
// seconds, announced.

/** How long the ✓ stays. */
const COPIED_MS = 2_000;

export function AnswerCopyButton({
  text,
  discussionId,
  always,
}: {
  text: string;
  discussionId: number | null;
  /** Under the last answer: shown at rest too. */
  always: boolean;
}) {
  const refs = useMemo(() => answerExcerpts(text), [text]);
  // The same queries as the answer's cards: their passages, read once.
  const results = useQueries({
    queries: refs.map((ref) => ({
      ...orpc.chat.excerpt.queryOptions({
        input: {
          discussionId: discussionId ?? 0,
          episodeId: ref.episodeId,
          fromMs: ref.fromMs,
          toMs: ref.toMs,
        },
        gcTime: 0,
      }),
      enabled: discussionId !== null,
    })),
  });
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const loading = discussionId !== null && results.some((result) => result.isPending);
  const excerpt = (ref: ExcerptRef) =>
    results[refs.findIndex((named) => samePassage(named, ref))]?.data;
  const copy = () => {
    const words = { excerptTitle: m.excerpt_title(), missing: m.excerpt_missing() };
    void copyDocument({
      text: answerDocument(text, excerpt, words),
      html: answerHtml(text, excerpt, words),
    }).then((written) => {
      if (written) setCopied(true);
    });
  };
  const label = m.chat_copy_answer();
  return (
    <div className="flex">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-s"
              aria-label={label}
              disabled={loading}
              className={cn(
                "-ms-xxs text-cte-text-muted",
                !always && !copied && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
              )}
              onClick={copy}
            />
          }
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </TooltipTrigger>
        <TooltipPopup side="bottom">{label}</TooltipPopup>
      </Tooltip>
      <span role="status" className="sr-only">
        {copied ? m.excerpt_copied() : ""}
      </span>
    </div>
  );
}
