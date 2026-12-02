import { Button } from "@sondine/ui/components/button";
import { Hint, HintDemo, HintDemoStep } from "@sondine/ui/components/hint";
import { useMutation, useQuery } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { listeningView } from "../status/listening-view";

// A day with nothing heard (ADR 057): one short line; today, the one thing to
// do when listening is paused, and how Sondine listens
// behind a click, until it is understood.

export function EmptyDay({ isToday }: { isToday: boolean }) {
  const status = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true }));
  const resume = useMutation(orpc.listening.resume.mutationOptions());
  const paused =
    status.data !== undefined &&
    listeningView(status.data.listening, status.data.spool).actions[0] === "resume";
  return (
    <section className="flex flex-col items-start gap-m py-l">
      <div className="flex items-center gap-xxs text-cte-text-muted">
        {isToday ? m.today_empty() : m.today_empty_day()}
        {isToday ? <ListenHint /> : null}
      </div>
      {isToday && paused ? (
        <Button isPending={resume.isPending} onClick={() => resume.mutate({})}>
          {m.tray_resume()}
        </Button>
      ) : null}
    </section>
  );
}

/** How a day fills: nothing to start, each conversation comes here, then its text. */
function ListenHint() {
  return (
    <Hint
      id="today.how-listening"
      label={m.hint_how()}
      title={m.hint_listen_title()}
      line={m.hint_listen_line()}
      done={m.hint_done()}
      demo={
        <HintDemo>
          <HintDemoStep className="flex items-center gap-xs text-body-s">
            <span className="size-xs shrink-0 corner-full bg-error" />
            <span className="font-medium">{m.episode_context_in_person()}</span>
            <span className="text-cte-text-muted">{m.ongoing_listening_short()}</span>
          </HintDemoStep>
          <HintDemoStep
            at={1200}
            className="flex flex-col corner-s bg-neutral-1 px-s py-xs shadow-m"
          >
            <span className="font-medium text-body-s">{m.hint_demo_call()}</span>
            <span className="text-body-s text-cte-text-muted">{m.hint_demo_said()}</span>
          </HintDemoStep>
        </HintDemo>
      }
    />
  );
}
