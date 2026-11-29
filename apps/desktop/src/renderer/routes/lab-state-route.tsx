import { useParams } from "@tanstack/react-router";
import { Loading, WindowLoading } from "../components/shell/loading-screen";
import { screenClassName, titleClassName } from "../components/shell/screen";
import { SettingsGroup, SettingsRow } from "../components/settings/settings-rows";
import { m } from "../paraglide/messages.js";

// Development only (see router.tsx): what the window shows while it waits or
// when a screen breaks, for the flow lab's « Attentes et erreurs » (ADR 049).
// The real components; only the error is invented.

/** The window waiting for core, its slow start, or a screen that broke. */
export function LabStateRoute() {
  const { state } = useParams({ from: "/lab-state/$state" });
  switch (state) {
    case "slow":
      return <WindowLoading slowAfterMs={0} />;
    case "error":
      return <Broken />;
    default:
      return <WindowLoading />;
  }
}

/** Throws while rendering, as a broken screen does: the route's error page shows. */
function Broken(): never {
  throw new TypeError("Cannot read properties of undefined (reading 'speakers')");
}

/** A Settings page whose section waits for its answer: the quiet spinner, in the shell. */
export function LabPendingRoute() {
  return (
    <div className={screenClassName}>
      <h1 className={titleClassName}>{m.nav_settings()}</h1>
      <div className="flex w-full max-w-[40rem] flex-col gap-xl">
        <SettingsGroup title={m.settings_vocabulary_title()}>
          <SettingsRow label={m.vocabulary_word_label()}>
            <Loading />
          </SettingsRow>
        </SettingsGroup>
      </div>
    </div>
  );
}
