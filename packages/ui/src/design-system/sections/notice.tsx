import { Button } from "../../components/button";
import { Notice } from "../../components/notice";
import { Section, Specimen } from "../section";

export default function NoticeSection() {
  return (
    <Section id="notice" title="Notice">
      <Specimen
        label="Errors and warnings: a calm surface, the color in the icon"
        className="flex-col items-stretch"
      >
        <Notice>Cette version de Sondine ne peut pas laisser un agent la lire.</Notice>
        <Notice variant="warning" action={<Button variant="secondary">Réessayer</Button>}>
          Claude ne répond pas · nouvel essai bientôt.
        </Notice>
        <Notice variant="neutral">Le texte en direct est approximatif.</Notice>
      </Specimen>
    </Section>
  );
}
