import { DesignSystemPage } from "@sondine/ui/design-system";
import { AnnotationSpecimens } from "../components/episode/annotation-specimens";

/** Development only (see router.tsx). */
export function DesignSystemRoute() {
  return (
    <DesignSystemPage>
      <AnnotationSpecimens />
    </DesignSystemPage>
  );
}
