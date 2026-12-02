import { ScrollFade } from "../../components/scroll-fade";
import { Section, Specimen } from "../section";

const ROWS = [
  "Général",
  "Écoute",
  "Confidentialité",
  "Transcription",
  "Vocabulaire",
  "Voix",
  "Journal du jour",
  "Dictée",
  "iPhone",
  "Agents",
  "Données",
  "Statistiques",
  "Avancé",
];

export default function ScrollFadeSection() {
  return (
    <Section id="scroll-fade" title="Scroll fade">
      <p className="text-body-xs text-cte-text-muted">
        Coverage gap: no Graphical specification. Built from the theme foundations.
      </p>
      <Specimen label="Taller than its room, fits">
        <ScrollFade className="h-[10rem] w-[14rem] corner-s bg-cte-surface p-xs">
          <ul className="flex flex-col gap-xxs">
            {ROWS.map((row) => (
              <li key={row} className="corner-s px-s py-xs">
                {row}
              </li>
            ))}
          </ul>
        </ScrollFade>
        <ScrollFade className="h-[10rem] w-[14rem] corner-s bg-cte-surface p-xs">
          <ul className="flex flex-col gap-xxs">
            {ROWS.slice(0, 3).map((row) => (
              <li key={row} className="corner-s px-s py-xs">
                {row}
              </li>
            ))}
          </ul>
        </ScrollFade>
      </Specimen>
    </Section>
  );
}
