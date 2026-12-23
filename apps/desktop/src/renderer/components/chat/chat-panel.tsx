import type {
  ChatChoice,
  ChatDiscussion,
  ChatFailure,
  ChatFocus,
  ChatMessage,
  ChatProvider,
  ChatToolFailure,
  ChatToolUse,
} from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Notice } from "@sondine/ui/components/notice";
import {
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@sondine/ui/components/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import {
  ArrowUpIcon,
  ChatIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  LockIcon,
  LoaderIcon,
  PlusIcon,
  SparkleIcon,
  StopIcon,
  XIcon,
} from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { SKY_VIOLET, SkySurface } from "../welcome/sky-surface";
import { dayOf } from "../../lib/day";
import { useMediaQuery } from "../../lib/media-query";
import { dayTitle, longDate } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { useAgentPanel } from "./agent-panel-state";
import { AnswerText } from "./answer-text";
import { ChatOverview } from "./chat-overview";
import { draftKey, useDraft } from "./composer-drafts";
import { discussingProviders, initialChoice, ModelPicker } from "./model-picker";
import {
  DEFAULT_SIZE,
  KEY_STEP_PX,
  PANEL_DEFAULT_PX,
  PANEL_OVER_SCREEN,
  resized,
  toggleWide,
  usePanelSize,
} from "./panel-size";
import { toolTarget } from "./tool-target";
import { ChatConfirmDialog } from "../settings/chat-section";
import { NARROW_WINDOW } from "../shell/app-sidebar";
import { useToday } from "../../lib/today";
import { forgetDiscussions } from "./discussion-copies";
import { discussionCopies } from "./discussion-follow";
import { explains, isFailure } from "./tool-failure";
import { AnswerCopyButton } from "./answer-copy-button";

// The agent panel (ADR 027, ADR 037): Téo asks, an agent of his own
// subscription answers from what Sondine recorded, reading it through
// Sondine's tools only. It opens beside any screen (⌘J, « Demander »), on the
// conversation, day or person there: a chip says where it starts (limited
// to a conversation it opens on, ADR 052), and otherwise the agent reads
// everything else. The discussion open with each read the agent made (a
// failed one says why on a click), and the box to write in with the model
// and the effort to use; a new one and deleting it are in its « ⋯ ». A
// button in its header shows every discussion instead (the overview). Its
// edge drags it wider, and another button gives a wide view. Nothing is
// sent before Téo sends a message; what leaves is said
// where the discussion is turned on (ADR 027).

function failureText(failure: ChatFailure): string {
  switch (failure.code) {
    case "signed-out":
      return m.chat_failure_signed_out();
    case "usage-limit":
      return m.chat_failure_usage_limit();
    case "context-full":
      return m.chat_failure_context_full();
    case "unavailable":
      return m.chat_failure_unavailable();
    case "crashed":
      return m.chat_failure_crashed();
    case "refused-tool":
      return m.chat_failure_refused_tool();
    case "protocol":
      return m.chat_failure_protocol();
  }
}

function providerProblem(provider: ChatProvider): string | null {
  switch (provider.state) {
    case "ready":
      return null;
    case "missing":
      return m.chat_provider_missing();
    case "signed-out":
      return m.chat_provider_signed_out();
    case "unsupported":
      return m.chat_provider_unsupported();
    case "failed":
      return m.chat_provider_failed();
  }
}

function toolLabel(tool: ChatToolUse): string {
  switch (tool.tool) {
    case "search_transcripts":
      return m.chat_tool_search({ query: tool.query ?? "…" });
    case "get_episode":
      return m.chat_tool_episode();
    case "list_episodes":
      return m.chat_tool_episodes();
    case "get_day_overview":
      return m.chat_tool_day();
    case "list_people":
      return m.chat_tool_people();
    case "get_person":
      return m.chat_tool_person();
    case "get_context_item":
      return m.chat_tool_context();
    case "get_status":
      return m.chat_tool_status();
    case "get_journal":
      return m.chat_tool_journal();
    case "list_commitments":
      return m.chat_tool_commitments();
    default:
      return m.chat_tool_other({ tool: tool.tool });
  }
}

function toolFailureText(failure: ChatToolFailure | null): string {
  switch (failure) {
    case "too-long":
      return m.chat_tool_failure_too_long();
    case "outside-limit":
      return m.chat_tool_failure_outside_limit();
    case "invalid":
      return m.chat_tool_failure_invalid();
    case "not-found":
      return m.chat_tool_failure_not_found();
    case "busy":
      return m.chat_tool_failure_busy();
    case "changed":
      return m.chat_tool_failure_changed();
    case "unfinished":
      return m.chat_tool_failure_unfinished();
    case "error":
    case null:
      return m.chat_tool_failure_error();
  }
}

/**
 * One read of the agent. A failed one opens, on a click, a line on why; it
 * links to no conversation, and a read of the conversation on screen links
 * to none either (it would open nothing).
 */
function ToolLine({ tool }: { tool: ChatToolUse }) {
  const agent = useAgentPanel();
  const [explained, setExplained] = useState(false);
  const today = dayOf(Date.now());
  const target = toolTarget(tool, agent.screenFocus);
  const label = (
    <>
      {toolLabel(tool)}
      {tool.day === null ? null : ` · ${dayTitle(tool.day, today)}`}
      {tool.results === null || tool.tool !== "search_transcripts"
        ? null
        : ` · ${m.chat_tool_results({ count: tool.results })}`}
    </>
  );
  return (
    <li className="flex flex-col gap-xxs">
      <div className="flex items-center gap-xxs">
        {tool.state === "running" ? (
          <LoaderIcon className="animate-spin motion-reduce:animate-none" />
        ) : null}
        {explains(tool) ? (
          <button
            type="button"
            aria-expanded={explained}
            onClick={() => setExplained((current) => !current)}
            className="inline-flex min-w-0 items-center gap-xxs corner-xs text-start focus-ring control-hover:text-cte-text"
          >
            <span className="min-w-0 truncate">
              {label}
              {isFailure(tool) ? (
                <span className="text-error"> · {m.chat_tool_failed()}</span>
              ) : null}
            </span>
            <ChevronDownIcon
              className={cn(
                "shrink-0 transition-transform duration-motion ease-motion motion-reduce:transition-none",
                explained && "rotate-180",
              )}
            />
          </button>
        ) : (
          <span className="min-w-0 truncate">
            {label}
            {tool.state === "failed" ? ` · ${m.chat_tool_outside_limit()}` : null}
          </span>
        )}
        {target === null ? null : (
          <Link
            to="/episode/$id"
            params={{ id: String(target.episodeId) }}
            search={target.atMs === null ? {} : { t: target.atMs }}
            className="shrink-0 corner-xs underline underline-offset-4 focus-ring"
          >
            {m.chat_open()}
          </Link>
        )}
      </div>
      {explains(tool) && explained ? (
        <p className="text-body-xs text-cte-text-muted">{toolFailureText(tool.failure)}</p>
      ) : null}
    </li>
  );
}

/**
 * What the agent did, one step at a time (Téo, 2026-12-01: minimal, not a
 * list): while it works, only its current step, under a shimmer, replacing
 * the one before; once it writes, one quiet line that unfolds the steps.
 */
function ToolSteps({ tools, working }: { tools: readonly ChatToolUse[]; working: boolean }) {
  const [open, setOpen] = useState(false);
  // A read refused outside the discussion's limit is the limit doing its job,
  // not a failure (Téo, 2026-12-01), and one refused for its size is advice
  // (2026-12-23): no red for either.
  const failed = tools.filter((tool) => isFailure(tool));
  if (working) {
    const current = tools.at(-1);
    return (
      <div className="flex items-center gap-xs text-body-s" aria-live="polite">
        <ThinkingMark />
        {current === undefined ? (
          <span className="chat-shimmer">{m.chat_answering()}</span>
        ) : (
          <span key={current.id} className="chat-step-in min-w-0 truncate">
            <span className="chat-shimmer">{toolLabel(current)}</span>
          </span>
        )}
      </div>
    );
  }
  if (tools.length === 0) return null;
  return (
    <div className="flex flex-col gap-xxs text-body-s text-cte-text-muted">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-xxs self-start corner-xs focus-ring control-hover:text-cte-text"
      >
        <SparkleIcon className="shrink-0" />
        {m.chat_steps({ count: tools.length })}
        {failed.length === 0 ? null : <span className="text-error">· {m.chat_tool_failed()}</span>}
        <ChevronDownIcon
          className={cn(
            "shrink-0 transition-transform duration-motion ease-motion motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <ul className="flex flex-col gap-xxs border-s-[1px] border-neutral-4 ps-s">
          {tools.map((tool) => (
            <ToolLine key={tool.id} tool={tool} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The agent at work: three dots of the panel's violet, breathing in turn. */
function ThinkingMark() {
  return (
    <span aria-hidden className="chat-thinking inline-flex shrink-0 items-center gap-[3px]">
      <span />
      <span />
      <span />
    </span>
  );
}

function Message({
  message,
  discussionId,
  last,
}: {
  message: ChatMessage;
  discussionId: number | null;
  /** The discussion's last answer: its copy shows at rest. */
  last: boolean;
}) {
  if (message.role === "user") {
    return (
      <div className="max-w-[85%] self-end corner-m bg-color-1 px-m py-s whitespace-pre-wrap text-cte-accent-text">
        {message.text}
      </div>
    );
  }
  return (
    <div className="group flex flex-col gap-xs">
      <ToolSteps tools={message.tools} working={message.streaming && message.text === ""} />
      {message.text === "" ? null : (
        <AnswerText text={message.text} discussionId={discussionId} arriving={message.streaming} />
      )}
      {message.stopped ? (
        <p className="text-body-s text-cte-text-muted">{m.chat_stopped()}</p>
      ) : null}
      {message.failure === null ? null : <Notice>{failureText(message.failure)}</Notice>}
      {/* An answer done, with words: not one arriving, nor one stopped before any. */}
      {message.streaming || message.text.trim() === "" ? null : (
        <AnswerCopyButton text={message.text} discussionId={discussionId} always={last} />
      )}
    </div>
  );
}

/** The open discussion's « ⋯ »: a new discussion, or deleting this one. */
function DiscussionMenu({ current }: { current: number }) {
  const agent = useAgentPanel();
  const queryClient = useQueryClient();
  const remove = useMutation(
    orpc.chat.remove.mutationOptions({
      // Every copy of the discussion the window holds goes with it.
      onSuccess: () => forgetDiscussions(queryClient, discussionCopies()),
    }),
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={m.chat_menu_label()}
            isPending={remove.isPending}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-[18rem]">
        <MenuItem icon={<PlusIcon />} onClick={() => agent.show(null)}>
          {m.chat_new()}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          variant="danger"
          onClick={() =>
            remove.mutate({ discussionId: current }, { onSuccess: () => agent.show(null) })
          }
        >
          {m.chat_remove()}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** An icon button of the panel's header, its name in a tooltip. */
function HeaderButton({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-pressed={pressed}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function Composer({
  providers,
  lastChoice,
  discussionId,
  running,
  canRead,
  focus,
}: {
  /** The providers turned on, as their CLIs answered. */
  providers: readonly ChatProvider[];
  lastChoice: ChatChoice | null;
  discussionId: number | null;
  running: boolean;
  canRead: boolean;
  focus: ChatFocus | null;
}) {
  const agent = useAgentPanel();
  const queryClient = useQueryClient();
  // Kept while the box is not on screen (the overview, another discussion).
  const { text, setText, picked, setPicked } = useDraft(draftKey(discussionId, focus));
  const ready_ = providers.filter((candidate) => candidate.state === "ready");
  const choice = picked ?? initialChoice(ready_.length > 0 ? ready_ : providers, lastChoice);
  const provider =
    providers.find((candidate) => candidate.id === choice?.provider) ?? providers[0] ?? null;
  const send = useMutation(orpc.chat.send.mutationOptions());
  const stop = useMutation(orpc.chat.stop.mutationOptions());
  const problem = !canRead
    ? m.chat_no_relay()
    : provider === null
      ? null
      : providerProblem(provider);
  const ready = problem === null && choice !== null;
  // Another provider than the discussion's starts a new discussion: what was
  // said would otherwise leave for a second company (ADR 063).
  const target =
    discussionId !== null && lastChoice !== null && choice?.provider !== lastChoice.provider
      ? null
      : discussionId;

  const submit = () => {
    const message = text.trim();
    if (!ready || message === "" || running || send.isPending) return;
    setText("");
    send.mutate(
      { discussionId: target, text: message, choice, focus, limited: agent.newLimited },
      {
        onSuccess: (result) => {
          // Core keeps this choice for next time; the status says so without asking again.
          queryClient.setQueryData(orpc.chat.status.queryKey(), (previous) =>
            previous === undefined ? previous : { ...previous, choice },
          );
          if (result.discussionId !== discussionId) agent.show(result.discussionId, focus);
        },
        onError: () => setText(message),
      },
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex flex-col gap-xs">
      {problem === null ? null : <Notice>{problem}</Notice>}
      <div className="flex flex-col gap-xs corner-m bg-neutral-2 p-s inset-ring-[1px] inset-ring-neutral-4">
        <textarea
          // The panel opens to write (ADR 037).
          autoFocus
          aria-label={m.chat_placeholder()}
          placeholder={m.chat_placeholder()}
          value={text}
          maxLength={20_000}
          disabled={!ready}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          className={cn(
            // Never lower than its two empty lines: typing must not shrink it (Téo, 2026-12-01).
            "field-sizing-content max-h-[40vh] min-h-[calc(2*var(--line-m))]",
            "px-xs py-xxs",
            "text-body-m",
            "resize-none bg-transparent text-cte-text",
            "placeholder:text-cte-text-muted focus:outline-none",
          )}
        />
        <div className="flex items-center gap-xs">
          {choice === null ? null : (
            <ModelPicker
              providers={ready_}
              choice={choice}
              onChange={setPicked}
              disabled={!ready || running}
            />
          )}
          <span className="flex-1" />
          {running ? (
            <Button
              variant="secondary"
              size="icon"
              aria-label={m.chat_stop()}
              isPending={stop.isPending}
              onClick={() => {
                if (discussionId !== null) stop.mutate({ discussionId });
              }}
            >
              <StopIcon />
            </Button>
          ) : (
            <Button
              size="icon"
              aria-label={m.chat_send()}
              disabled={!ready || text.trim() === ""}
              isPending={send.isPending}
              onClick={submit}
            >
              <ArrowUpIcon />
            </Button>
          )}
        </div>
      </div>
      {send.error === null ? null : <Notice>{errorMessage(send.error)}</Notice>}
    </div>
  );
}

export function ChatPanel() {
  // Its dates (« today », the overview's days, the focus chip) follow midnight while it stays open.
  useToday();
  const agent = useAgentPanel();
  const queryClient = useQueryClient();
  const status = useQuery(orpc.chat.status.queryOptions());
  const enabled = status.data?.enabled === true;
  const discussionId = agent.discussionId;
  const view = useQuery(
    orpc.chat.watch.experimental_liveOptions({
      input: { discussionId },
      retry: true,
      enabled,
    }),
  );
  const refresh = useMutation({
    mutationFn: () => orpc.chat.status.call({ refresh: true }),
    onSuccess: (next) => queryClient.setQueryData(orpc.chat.status.queryKey(), next),
  });
  const thread = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const discussion = view.data?.discussion ?? null;

  // Follow the answer while Téo is at the bottom of the thread.
  useEffect(() => {
    const element = thread.current;
    if (element !== null && stuck.current) element.scrollTop = element.scrollHeight;
  }, [view.data?.revision]);

  // The discussion's provider, else the first one on (ADR 063).
  const provider =
    discussingProviders(status.data).find((candidate) => candidate.id === discussion?.provider) ??
    discussingProviders(status.data)[0] ??
    null;
  const running = discussion?.running === true;
  const overview = agent.overview;
  const over = useMediaQuery(PANEL_OVER_SCREEN);
  const panel = usePanelSize({ over, compactSidebar: useMediaQuery(NARROW_WINDOW) });
  const [dragging, setDragging] = useState(false);
  // The sky from the panel's top: while off, and on a new discussion's opening
  // (Téo, 2026-12-01: the same as the off panel, not a card at the bottom).
  const greeting =
    enabled && !overview && provider !== null && (discussion?.messages ?? []).length === 0;
  const sky = (status.data !== undefined && !enabled) || greeting;

  return (
    <aside
      aria-label={m.nav_ask()}
      style={{ width: panel.width }}
      className={cn(
        "relative mb-xs me-xs flex shrink-0 flex-col gap-m corner-xs bg-cte-canvas p-m ring-[1px] ring-neutral-4",
        // Over the screen, lifted off it.
        over && "shadow-m",
        // The wide view eases in; a drag follows the pointer at once.
        !dragging &&
          "transition-[width] duration-motion-large ease-motion-large motion-reduce:transition-none",
      )}
    >
      <ResizeHandle panel={panel} onDragging={setDragging} />
      <PanelSky shown={sky} />
      <div
        className={cn(
          "relative flex items-center gap-xxs",
          // On the sky, the header's icons are white.
          sky && "sondine-sky-ink **:data-[variant=ghost]:text-current",
        )}
      >
        {overview ? (
          <h2 className="min-w-0 truncate px-s font-body font-medium text-body-m">
            {m.chat_list_label()}
          </h2>
        ) : status.data !== undefined && !enabled ? null : (
          // Off, the scope has nothing to act on (Téo, 2026-12-01).
          <FocusChip discussion={discussion} />
        )}
        <span className="flex-1" />
        {panel.bounds.max > PANEL_DEFAULT_PX ? (
          <HeaderButton
            label={panel.wide ? m.chat_panel_narrow() : m.chat_panel_widen()}
            pressed={panel.wide}
            onClick={() => panel.save(toggleWide(panel.size, panel.bounds))}
          >
            {panel.wide ? <ChevronRightIcon /> : <ChevronLeftIcon />}
          </HeaderButton>
        ) : null}
        {!enabled ? null : overview ? (
          <HeaderButton label={m.chat_new()} onClick={() => agent.show(null)}>
            <PlusIcon />
          </HeaderButton>
        ) : (
          <HeaderButton label={m.chat_overview_open()} onClick={agent.showOverview}>
            <ChatIcon />
          </HeaderButton>
        )}
        {enabled && !overview && discussion !== null ? (
          <DiscussionMenu current={discussion.id} />
        ) : null}
        <Button variant="ghost" size="icon" aria-label={m.close()} onClick={agent.close}>
          <XIcon />
        </Button>
      </div>
      {status.error === null ? null : <Notice>{errorMessage(status.error)}</Notice>}
      {status.data === undefined ? null : !enabled ? (
        <ChatOff />
      ) : overview ? (
        <ChatOverview
          discussions={view.data?.discussions ?? []}
          current={discussion?.id ?? null}
          erased={view.data?.erased ?? 0}
          modelName={(model) =>
            provider?.models.find((candidate) => candidate.id === model)?.name ?? model
          }
        />
      ) : provider === null ? (
        <p className="flex items-center gap-xxs text-cte-text-muted">
          <LoaderIcon className="animate-spin motion-reduce:animate-none" />
          {m.chat_checking()}
        </p>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col gap-m">
          <div
            ref={thread}
            onScroll={(event) => {
              const element = event.currentTarget;
              stuck.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
            }}
            // Its text fades at the edges instead of being cut (Téo, 2026-12-01).
            className="flex min-h-0 flex-1 flex-col gap-l overflow-y-auto [mask-image:linear-gradient(to_bottom,transparent,black_var(--space-m),black_calc(100%-var(--space-l)),transparent)] pt-m pb-l"
          >
            {greeting ? <ChatHello /> : null}
            {(discussion?.messages ?? []).map((message, index, messages) => (
              <Message
                key={message.id}
                message={message}
                discussionId={discussion?.id ?? null}
                last={messages.findLastIndex((other) => other.role === "agent") === index}
              />
            ))}
          </div>
          <Composer
            // A box per discussion, and for a new one per focus: moving from one
            // conversation to another starts from that one's own draft.
            key={draftKey(
              discussion?.id ?? null,
              discussion === null ? agent.screenFocus : discussion.focus,
            )}
            providers={discussingProviders(status.data)}
            lastChoice={
              discussion === null
                ? status.data.choice
                : {
                    provider: discussion.provider,
                    model: discussion.model,
                    effort: discussion.effort,
                  }
            }
            discussionId={discussion?.id ?? null}
            running={running}
            canRead={status.data.canRead}
            focus={discussion === null ? agent.screenFocus : discussion.focus}
          />
          {provider.state === "ready" ? null : (
            <div>
              <Button
                variant="ghost"
                isPending={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                {m.chat_refresh()}
              </Button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

/**
 * The panel's left edge: dragged, it sets the width (kept for next time);
 * the arrow keys move it by a step, a double click gives back the default.
 */
function ResizeHandle({
  panel,
  onDragging,
}: {
  panel: ReturnType<typeof usePanelSize>;
  onDragging: (dragging: boolean) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const widthAt = (clientX: number) =>
    drag.current === null ? panel.width : drag.current.width + drag.current.x - clientX;
  const end = (clientX: number) => {
    if (drag.current === null) return;
    panel.save(resized(widthAt(clientX), panel.bounds));
    drag.current = null;
    onDragging(false);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={m.chat_panel_resize()}
      aria-valuemin={panel.bounds.min}
      aria-valuemax={panel.bounds.max}
      aria-valuenow={panel.width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // No text selection while dragging.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: panel.width };
        onDragging(true);
      }}
      onPointerMove={(event) => {
        if (drag.current !== null) panel.preview(resized(widthAt(event.clientX), panel.bounds));
      }}
      onPointerUp={(event) => end(event.clientX)}
      onPointerCancel={(event) => end(event.clientX)}
      onDoubleClick={() => panel.save(DEFAULT_SIZE)}
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowLeft" ? KEY_STEP_PX : event.key === "ArrowRight" ? -KEY_STEP_PX : 0;
        if (step === 0) return;
        event.preventDefault();
        panel.save(resized(panel.width + step, panel.bounds));
      }}
      className="group absolute inset-y-zero start-zero z-10 flex w-s -translate-x-1/2 cursor-col-resize touch-none justify-center outline-none"
    >
      <span
        aria-hidden
        className={cn(
          "h-full w-[2px] corner-full bg-transparent",
          "transition-colors duration-motion ease-motion motion-reduce:transition-none",
          "group-hover:bg-neutral-5 group-focus-visible:bg-cte-focus group-active:bg-cte-focus",
        )}
      />
    </div>
  );
}

/**
 * Where the discussion starts: « Cette conversation », « Ce jour », a person,
 * or « Tout ». Its menu limits the agent to it (ADR 037); a lock says so.
 */
function FocusChip({ discussion }: { discussion: ChatDiscussion | null }) {
  const agent = useAgentPanel();
  const setLimited = useMutation(orpc.chat.setLimited.mutationOptions());
  // A discussion keeps the focus it started on; a new one takes the screen's.
  const focus = discussion === null ? agent.screenFocus : discussion.focus;
  const limited =
    discussion === null
      ? agent.newLimited
      : setLimited.isPending
        ? setLimited.variables.limited
        : discussion.limited;
  const onLimited = (next: boolean) =>
    discussion === null
      ? agent.setNewLimited(next)
      : setLimited.mutate({ discussionId: discussion.id, limited: next });
  const person = useQuery({
    ...orpc.people.get.queryOptions({
      input: { personId: focus?.kind === "person" ? focus.personId : 0 },
    }),
    enabled: focus?.kind === "person",
  });
  const label =
    focus === null
      ? m.agent_focus_all()
      : focus.kind === "episode"
        ? m.agent_focus_episode()
        : focus.kind === "day"
          ? focus.day === dayOf(Date.now())
            ? m.agent_focus_today()
            : longDate(focus.day, dayOf(Date.now()))
          : (person.data?.summary.person.name ?? m.agent_focus_person());
  const chip =
    // Its own text color: the header above a sky is white, the chip stays as on the page.
    "inline-flex min-w-0 items-center gap-xxs corner-s bg-neutral-3 px-s py-xxs font-medium text-body-s text-cte-text";
  if (focus === null) {
    return (
      <span className={chip}>
        <SparkleIcon className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <Menu>
      <MenuTrigger render={<button type="button" className={cn(chip, "focus-ring")} />}>
        {limited ? <LockIcon className="shrink-0" /> : <SparkleIcon className="shrink-0" />}
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="shrink-0 text-cte-text-muted" />
      </MenuTrigger>
      <MenuPopup align="start" className="w-[18rem]">
        {/* Two plain choices (Téo, 2026-12-01: « limiter » read as already limited):
            everything, starting here; or this alone. Each says what it does under it. */}
        <MenuRadioGroup
          value={limited ? "only" : "all"}
          onValueChange={(value) => onLimited(value === "only")}
        >
          <MenuRadioItem value="all" label={m.agent_scope_all()}>
            <span className="flex flex-col gap-xxs py-xxs whitespace-normal">
              <span>{m.agent_scope_all()}</span>
              <span className="text-body-xs text-cte-text-muted">
                {m.agent_scope_all_hint({ focus: label })}
              </span>
            </span>
          </MenuRadioItem>
          <MenuRadioItem value="only" label={m.agent_limit({ focus: label })}>
            <span className="flex flex-col gap-xxs py-xxs whitespace-normal">
              <span>{m.agent_limit({ focus: label })}</span>
              <span className="text-body-xs text-cte-text-muted">{m.agent_limit_on()}</span>
            </span>
          </MenuRadioItem>
        </MenuRadioGroup>
        {setLimited.error === null ? null : (
          <p role="alert" className="px-s pb-xxs text-body-xs text-error">
            {errorMessage(setLimited.error)}
          </p>
        )}
      </MenuPopup>
    </Menu>
  );
}

/**
 * The panel while the discussion is off (Téo, 2026-12-01: make one want to
 * use it): the site's violet sky from the panel's top, fading out by its
 * middle, the one button that turns it on (after the same word on what
 * leaves the Mac as Settings), and the box to write in, grey until then.
 */
function ChatOff() {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="relative flex flex-1 flex-col gap-m">
      <div className="sondine-sky-ink flex flex-col items-start gap-m pt-l">
        <span aria-hidden className="text-display-s">
          <SparkleIcon />
        </span>
        <div className="flex flex-col gap-xxs">
          <h2 className="font-display font-medium text-display-xs">{m.chat_off_title()}</h2>
          <p className="text-body-m opacity-85">{m.chat_off_line()}</p>
        </div>
        {/* The panel's call, larger than a row's button (Téo, 2026-12-01). */}
        <Button className="px-l py-s text-body-m" onClick={() => setConfirming(true)}>
          {m.chat_off_turn_on()}
        </Button>
      </div>
      <span className="flex-1" />
      <div
        aria-disabled
        className="flex flex-col gap-xs corner-m bg-neutral-2 p-s opacity-60 inset-ring-[1px] inset-ring-neutral-4"
      >
        <textarea
          disabled
          aria-label={m.chat_placeholder()}
          placeholder={m.chat_placeholder()}
          className="min-h-[calc(2*var(--line-m))] resize-none bg-transparent px-xs py-xxs text-body-m outline-none placeholder:text-cte-text-muted"
        />
        <span className="flex justify-end">
          <Button variant="secondary" size="icon" disabled aria-label={m.chat_send()}>
            <ArrowUpIcon />
          </Button>
        </span>
      </div>
      <ChatConfirmDialog open={confirming} onOpenChange={setConfirming} />
    </div>
  );
}

/** The panel's sky (off, or a new discussion): from the top edge, fading out a little above the box to write in. */
function PanelSky({ shown }: { shown: boolean }) {
  // Kept a moment after it hides, so the first message fades it out instead of cutting it.
  const [mounted, setMounted] = useState(shown);
  useEffect(() => {
    if (shown) {
      setMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), 700);
    return () => window.clearTimeout(timer);
  }, [shown]);
  if (!mounted) return null;
  return (
    <div
      aria-hidden
      data-shown={shown ? "" : undefined}
      className="chat-sky pointer-events-none absolute inset-x-zero top-zero h-[68%] overflow-hidden corner-t-xs [mask-image:linear-gradient(to_bottom,black_55%,transparent)]"
    >
      <SkySurface colors={SKY_VIOLET} className="absolute inset-zero" />
    </div>
  );
}

/**
 * A new discussion's opening, on the panel's sky as the off panel is: the
 * sparkle and one question at the top, until the first message.
 */
function ChatHello() {
  return (
    <div className="sondine-sky-ink flex flex-col items-start gap-m pt-l">
      <span aria-hidden className="text-display-s">
        <SparkleIcon />
      </span>
      <p className="font-display font-medium text-display-xs">{m.chat_hello()}</p>
    </div>
  );
}
