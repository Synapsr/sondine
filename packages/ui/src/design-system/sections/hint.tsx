import { Avatar, AvatarFallback } from "../../components/avatar";
import { Button } from "../../components/button";
import { Hint, HintDemo, HintDemoStep } from "../../components/hint";
import { resetSeen } from "../../lib/seen";
import { Section, Specimen } from "../section";

/** A demo made of the system's own parts on invented data: naming a voice. */
function NameVoiceDemo() {
  return (
    <HintDemo>
      <HintDemoStep className="flex items-center gap-xs">
        <Avatar>
          <AvatarFallback>2</AvatarFallback>
        </Avatar>
        <span className="font-medium whitespace-nowrap">Voice 2</span>
      </HintDemoStep>
      <HintDemoStep
        at={900}
        className="flex items-center gap-xs self-start corner-xs bg-neutral-1 px-s py-xxs inset-ring-s inset-ring-neutral-4"
      >
        <span className="text-body-s text-cte-text-muted">Name:</span>
        <span className="font-medium text-body-s">Camille</span>
      </HintDemoStep>
      <HintDemoStep at={1900} className="flex items-center gap-xs">
        <Avatar>
          <AvatarFallback>C</AvatarFallback>
        </Avatar>
        <span className="font-medium">Camille</span>
        <span className="whitespace-nowrap text-cte-text-muted">· 12 conversations</span>
      </HintDemoStep>
    </HintDemo>
  );
}

export default function HintSection() {
  return (
    <Section id="hint" title="Hint">
      <Specimen label="Behind a click: one line on hover, a demo on click, gone once got">
        <span className="font-medium text-body-m">Voices</span>
        <Hint
          id="design-system.name-voice"
          label="How it works"
          line="Name a voice once: every conversation shows it."
          title="Name a voice"
          done="Got it"
          demo={<NameVoiceDemo />}
        />
      </Specimen>
      <Specimen label="A chip as the trigger">
        <Hint
          id="design-system.chip"
          label="What is a moment?"
          line="Short exchanges nobody started, kept by the hour."
          title="Moments"
          done="Got it"
          trigger={<Button variant="secondary" />}
        >
          <span className="text-body-s text-cte-text-muted">(understood: nothing shows)</span>
        </Hint>
      </Specimen>
      <Specimen label="Seen state">
        <Button variant="outline" onClick={resetSeen}>
          Show every help again
        </Button>
      </Specimen>
    </Section>
  );
}
