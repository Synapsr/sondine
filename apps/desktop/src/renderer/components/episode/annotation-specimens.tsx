import type { ContextItem } from "@sondine/api";
import { Section, Specimen } from "@sondine/ui/design-system";
import { useState } from "react";
import { AnnotationCard, AnnotationPanel } from "./annotation-panel";

// An annotation's card and panel on the design system page (ADR 065), on
// invented data: a drawn sheet, two keyframes, a mark, two speakers. The
// film has gone, as after its 7 days, so nothing is fetched.

const SHEET = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#3a3f47"/><rect x="24" y="24" width="128" height="72" fill="#5b6270"/><rect x="168" y="24" width="128" height="72" fill="#5b6270"/><ellipse cx="96" cy="60" rx="40" ry="22" fill="none" stroke="#ff453a" stroke-width="4"/></svg>',
)}`;

const ITEM: ContextItem = {
  id: 1,
  kind: "annotation",
  addedAtMs: 0,
  atMs: 760_000,
  segmentId: null,
  pinned: true,
  text: "",
  title: "Annotation",
  file: null,
  annotation: {
    durationMs: 47_000,
    aspect: 16 / 10,
    filmExpired: true,
    moments: [
      { startMs: 0, durationMs: 12_000 },
      { startMs: 29_000, durationMs: 18_000 },
    ],
    pieces: [],
    strokes: [],
    keyframes: [
      { index: 1, tMs: 3_200, image: SHEET, said: "regardez ici" },
      { index: 2, tMs: 31_500, image: SHEET, said: null },
    ],
    sheet: SHEET,
    marks: [
      { shape: "circle", tMs: 2_400, description: "circled region x 0.30–0.41, y 0.25–0.32" },
      {
        shape: "arrow",
        tMs: 30_800,
        description: "drew an arrow from x 0.50, y 0.65 pointing to x 0.70, y 0.50",
      },
    ],
  },
};

const SAID = [
  { who: "Moi", text: "Regardez ici, le total ne tombe pas juste.", startMs: 762_000 },
  { who: "Léa", text: "Ah oui, la deuxième ligne.", startMs: 765_000 },
];

export function AnnotationSpecimens() {
  const [open, setOpen] = useState(true);
  return (
    <Section id="annotation" title="Annotation (app)">
      <Specimen label="Card">
        <AnnotationCard
          annotation={ITEM.annotation}
          time="12:40"
          open={open}
          onOpen={() => setOpen((was) => !was)}
        />
      </Specimen>
      {open ? (
        <Specimen label="Panel, film expired" className="block">
          <AnnotationPanel
            item={ITEM}
            episodeId={1}
            time="12:40"
            said={(fromMs, toMs) =>
              SAID.filter((line) => line.startMs >= fromMs && line.startMs < toMs)
            }
            onClose={() => setOpen(false)}
            onOpenImages={() => undefined}
            onRemove={() => setOpen(false)}
            removing={false}
          />
        </Specimen>
      ) : null}
    </Section>
  );
}
