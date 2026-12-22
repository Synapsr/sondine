import type { AnalysisAutomaticStart } from "@sondine/api";
import { Avatar, AvatarFallback } from "@sondine/ui/components/avatar";
import { Badge } from "@sondine/ui/components/badge";
import { Hint, HintDemo, HintDemoStep } from "@sondine/ui/components/hint";
import { Progress } from "@sondine/ui/components/progress";
import { m } from "../../paraglide/messages.js";

// The episode's help behind a click (ADR 057): when Sondine transcribes, and
// how a voice gets its name. Each demo is the app's own parts on invented
// words, and is gone once « Compris » is pressed.

/** Beside « Transcrire maintenant »: the queue's rule, as its engine has it (ADR 067), shown once. */
export function TranscribeHint({ automaticStart }: { automaticStart: AnalysisAutomaticStart }) {
  return (
    <Hint
      id="episode.when-transcribed"
      label={m.hint_how()}
      title={m.hint_transcribe_title()}
      line={
        automaticStart === "in-use" ? m.hint_transcribe_line_in_use() : m.hint_transcribe_line()
      }
      done={m.hint_done()}
      demo={
        <HintDemo>
          <HintDemoStep className="flex items-center justify-between gap-s">
            <span className="font-medium text-body-s">{m.hint_demo_call()}</span>
            <Badge>{m.request_waiting()}</Badge>
          </HintDemoStep>
          <HintDemoStep at={1100}>
            <Progress aria-hidden value={62} />
          </HintDemoStep>
          <HintDemoStep at={2300} className="text-body-s text-cte-text-muted">
            {m.hint_demo_said()}
          </HintDemoStep>
        </HintDemo>
      }
    />
  );
}

/** Beside the voices, while one has no name: how to give it one, shown once. */
export function VoicesHint() {
  return (
    <Hint
      id="episode.name-voice"
      label={m.hint_how()}
      title={m.hint_voices_title()}
      line={m.hint_voices_line()}
      done={m.hint_done()}
      demo={
        <HintDemo>
          <HintDemoStep className="flex items-center gap-xs">
            <Avatar className="bg-voice-3">
              <AvatarFallback>2</AvatarFallback>
            </Avatar>
            <span className="font-medium text-body-s">{m.voice_number({ number: "2" })}</span>
          </HintDemoStep>
          <HintDemoStep
            at={1000}
            className="flex items-center gap-xs self-start corner-xs bg-neutral-1 px-s py-xxs inset-ring-s inset-ring-neutral-4"
          >
            <span className="font-medium text-body-s">{m.hint_demo_name()}</span>
          </HintDemoStep>
          <HintDemoStep at={2200} className="flex items-center gap-xs">
            <span className="text-body-s text-cte-text-muted">
              {m.voice_is_it({ name: m.hint_demo_name() })}
            </span>
            <span className="corner-xs bg-color-1 px-xs py-xxs font-medium text-body-xs text-cte-accent-text">
              {m.voice_yes()}
            </span>
          </HintDemoStep>
        </HintDemo>
      }
    />
  );
}
