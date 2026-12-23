import { Separator } from "@sondine/ui/components/separator";
import { Link } from "@tanstack/react-router";
import { Fragment, useMemo, type ReactNode } from "react";
import { AnswerExcerpt } from "./answer-excerpt";
import { parseAnswer, type Block, type Inline } from "./answer-markdown";

// An agent's answer on screen (ADR 027): the small Markdown of
// answer-markdown.ts, as React elements only. A link to a conversation opens
// it at its time; any other address is shown, never followed. A passage
// named as an excerpt is written by Sondine from the transcript
// (answer-excerpt.tsx); « --- » is a break.

const linkClassName = "corner-xs underline underline-offset-4 focus-ring";

function InlineNodes({ nodes }: { nodes: readonly Inline[] }): ReactNode {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return <Fragment key={index}>{node.text}</Fragment>;
      case "strong":
        return (
          <strong key={index} className="font-medium">
            <InlineNodes nodes={node.children} />
          </strong>
        );
      case "em":
        return (
          <em key={index}>
            <InlineNodes nodes={node.children} />
          </em>
        );
      case "code":
        return (
          <code key={index} className="corner-xs bg-neutral-3 px-xxs font-data text-body-xs">
            {node.text}
          </code>
        );
      case "episode":
        return (
          <Link
            key={index}
            to="/episode/$id"
            params={{ id: String(node.episodeId) }}
            search={node.atMs === null ? {} : { t: node.atMs }}
            className={linkClassName}
          >
            <InlineNodes nodes={node.children} />
          </Link>
        );
      case "link":
        return (
          <Fragment key={index}>
            <InlineNodes nodes={node.children} />
            <span className="text-cte-text-muted"> ({node.url})</span>
          </Fragment>
        );
    }
  });
}

function BlockNode({
  block,
  discussionId,
}: {
  block: Block;
  discussionId: number | null;
}): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return (
        <p>
          {block.lines.map((line, lineIndex) => (
            <Fragment key={lineIndex}>
              {lineIndex === 0 ? null : <br />}
              <InlineNodes nodes={line} />
            </Fragment>
          ))}
        </p>
      );
    case "list": {
      const items = block.items.map((item, itemIndex) => (
        <li key={itemIndex}>
          <InlineNodes nodes={item} />
        </li>
      ));
      return block.ordered ? (
        <ol className="flex list-decimal flex-col gap-xxs ps-l">{items}</ol>
      ) : (
        <ul className="flex list-disc flex-col gap-xxs ps-l">{items}</ul>
      );
    }
    case "rule":
      return <Separator className="my-xs" />;
    case "excerpt":
      // Outside a discussion (none yet), nothing can be read for it.
      return discussionId === null ? null : (
        <AnswerExcerpt passages={block.passages} discussionId={discussionId} />
      );
  }
}

export function AnswerText({
  text,
  discussionId,
  arriving = false,
}: {
  text: string;
  /** The discussion the answer belongs to: its reads decide what an excerpt may show. */
  discussionId: number | null;
  /** Still streaming: a passage's line being written waits for its link to close. */
  arriving?: boolean;
}) {
  const blocks = useMemo(() => parseAnswer(text, { arriving }), [text, arriving]);
  return (
    <div className="flex flex-col gap-s">
      {blocks.map((block, index) => (
        <BlockNode key={index} block={block} discussionId={discussionId} />
      ))}
    </div>
  );
}
