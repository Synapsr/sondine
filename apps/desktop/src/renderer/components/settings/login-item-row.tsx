import { Switch } from "@sondine/ui/components/switch";
import { useEffect, useState } from "react";
import { m } from "../../paraglide/messages.js";
import { SettingsRow } from "./settings-rows";

/**
 * « Ouvrir Sondine à l'ouverture de session »: a macOS login item, so
 * listening starts with the session. On once the first run ends (Téo,
 * 2026-11-29, welcome-screen.tsx). macOS keeps the setting; main reads and
 * writes it, and only remembers it in an unpackaged app (main/login-item.ts).
 */
export function LoginItemRow() {
  const [open, setOpen] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    window.sondine
      .loginItem()
      .then((value) => {
        if (live) setOpen(value);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <SettingsRow
      label={m.settings_login_item()}
      description={
        failed ? (
          <span role="alert" className="text-error">
            {m.error_generic()}
          </span>
        ) : (
          m.settings_login_item_hint()
        )
      }
      control={
        <Switch
          aria-label={m.settings_login_item()}
          checked={open ?? false}
          disabled={open === null}
          onCheckedChange={(checked) => {
            setOpen(checked);
            // macOS has the last word: the switch shows what it reports.
            window.sondine
              .loginItem(checked)
              .then((value) => {
                setOpen(value);
                setFailed(value !== checked);
              })
              .catch(() => {
                setFailed(true);
                void window.sondine.loginItem().then(setOpen, () => setOpen(null));
              });
          }}
        />
      }
    />
  );
}
