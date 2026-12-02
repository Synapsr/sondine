import { Badge } from "@sondine/ui/components/badge";
import { Hint, HintDemo, HintDemoStep } from "@sondine/ui/components/hint";
import { m } from "../../paraglide/messages.js";

// Settings' help behind a click (ADR 057), on the pages that need more than
// a row's words: what Sondine keeps, private zones, where it transcribes.
// One line under the pointer; on a click, a demo of the app's own parts on
// invented data, the line, and « Compris », after which the help is gone.

/** « Durée de conservation »: the audio goes after its days, the text stays. */
export function RetentionHint() {
  return (
    <Hint
      id="settings.retention"
      label={m.hint_how()}
      title={m.hint_retention_title()}
      line={m.hint_retention_line()}
      done={m.hint_done()}
      demo={
        <HintDemo>
          <HintDemoStep className="font-medium text-body-s">{m.hint_demo_call()}</HintDemoStep>
          <HintDemoStep at={1100} className="flex items-center gap-xs">
            <Badge>{m.hint_demo_audio_gone()}</Badge>
          </HintDemoStep>
          <HintDemoStep at={2300} className="flex flex-col gap-xxs">
            <span className="text-body-s text-cte-text-muted">{m.hint_demo_said()}</span>
            <span className="self-start">
              <Badge>{m.hint_demo_text_kept()}</Badge>
            </span>
          </HintDemoStep>
        </HintDemo>
      }
    />
  );
}

/** « Zones privées »: a place, an app, a site or hours, and what is kept of it. */
export function ZonesHint() {
  return (
    <Hint
      id="settings.zones"
      label={m.hint_how()}
      title={m.settings_privacy_zones()}
      line={m.hint_zones_line()}
      done={m.hint_done()}
      demo={
        <HintDemo>
          <HintDemoStep className="font-medium text-body-s">{m.hint_demo_zone()}</HintDemoStep>
          <HintDemoStep at={1100} className="text-body-s text-cte-text-muted">
            {m.privacy_zone_outcome({ name: m.hint_demo_zone() })}
          </HintDemoStep>
          <HintDemoStep at={2200} className="flex items-center gap-xs">
            <Badge>{m.privacy_outcome_text_only()}</Badge>
          </HintDemoStep>
        </HintDemo>
      }
    />
  );
}

/** « Où transcrire »: this Mac keeps the audio; a server receives it. */
export function WhereHint() {
  const rows = [
    { name: m.compute_device(), stays: true },
    { name: m.compute_own(), stays: false },
    { name: m.compute_beta(), stays: false },
  ];
  return (
    <Hint
      id="settings.where"
      label={m.hint_how()}
      title={m.compute_title()}
      line={m.hint_where_line()}
      done={m.hint_done()}
      demo={
        <HintDemo>
          {rows.map((row, at) => (
            <HintDemoStep
              key={row.name}
              at={at * 1000}
              className="flex items-center justify-between gap-s"
            >
              <span className="font-medium text-body-s">{row.name}</span>
              <Badge>{row.stays ? m.hint_demo_stays() : m.hint_demo_leaves()}</Badge>
            </HintDemoStep>
          ))}
        </HintDemo>
      }
    />
  );
}
