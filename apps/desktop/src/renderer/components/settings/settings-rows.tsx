import { cn } from "@sondine/ui";
import { Switch } from "@sondine/ui/components/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { InfoIcon } from "@sondine/ui/icon";
import { useId, type ReactNode } from "react";
import { errorMessage } from "../../core/orpc";
import { SeeAlso } from "./see-also";
import { relatedOf } from "./settings-index";

// A settings page's parts (Téo, 2026-11-29: less text, the patterns of the
// Mac's own settings, no cards and no dividers): rows on the page itself,
// apart by their own spacing. A row says what it is in a few words, one muted line at
// most, and holds its control at its end; what explains more stays out.

/**
 * A part of a settings page's title (Téo, 2026-12-02: the parts and their
 * weight told apart at a glance, as ElevenLabs' settings): darker and larger
 * than a row's name.
 */
export const sectionTitleClassName = "font-display font-medium text-display-xxs text-cte-text";

/** Rows that go together, a hairline between two, a title above them when the page has several. */
export function SettingsGroup({
  title,
  footer,
  children,
}: {
  title?: string;
  /** One muted line under the card, for what concerns all its rows. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={title === undefined ? undefined : id}
      className="flex flex-col gap-xs"
    >
      {title === undefined ? null : (
        <h2 id={id} className={sectionTitleClassName}>
          {title}
        </h2>
      )}
      <div className="flex flex-col [&>*+*]:border-t [&>*+*]:border-neutral-3">{children}</div>
      {footer === undefined ? null : (
        <div className="text-body-xs text-cte-text-muted">{footer}</div>
      )}
    </section>
  );
}

/** One setting: its name, a muted line, and its control at the end. */
export function SettingsRow({
  label,
  description,
  control,
  children,
  className,
  anchor,
}: {
  label: ReactNode;
  description?: ReactNode;
  /** The switch, the choice or the button, at the row's end. */
  control?: ReactNode;
  /** What shows under the row (a list, a field, a model). */
  children?: ReactNode;
  className?: string;
  /** Where Settings' search lands (settings-index.ts). */
  anchor?: string | undefined;
}) {
  return (
    <div data-setting={anchor} className={cn("flex flex-col gap-s py-m", className)}>
      <div className="flex flex-wrap items-center gap-x-m gap-y-xs">
        {/* Easy to read (Téo, 2026-12-02): little on a row, so its name larger, its line apart. */}
        <div className="flex min-w-[12rem] flex-1 flex-col gap-xxs">
          <span className="font-medium text-body-l">{label}</span>
          {description === undefined || description === null ? null : (
            <span className="text-body-s text-cte-text-muted">{description}</span>
          )}
        </div>
        {control === undefined ? null : <div className="flex shrink-0 items-center">{control}</div>}
      </div>
      {children}
      <SeeAlso of={anchor} />
    </div>
  );
}

/**
 * A switch's row: its name, one muted line (or what went wrong, in its
 * place), the switch at the end. `checked` is undefined until it is known.
 */
export function SettingsSwitchRow({
  label,
  description,
  checked,
  disabled = false,
  onCheckedChange,
  error = null,
  children,
  anchor,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean | undefined;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  error?: unknown;
  children?: ReactNode;
  anchor?: string | undefined;
}) {
  return (
    <SettingsRow
      anchor={anchor}
      label={label}
      description={
        error === null || error === undefined ? (
          description
        ) : (
          <span role="alert" className="text-error">
            {errorMessage(error)}
          </span>
        )
      }
      control={
        <Switch
          aria-label={label}
          checked={checked ?? false}
          disabled={checked === undefined || disabled}
          onCheckedChange={onCheckedChange}
        />
      }
    >
      {children}
    </SettingsRow>
  );
}

/** A part of a page Settings' search can land on, when it is not one row. */
export function SettingAnchor({ id, children }: { id: string; children: ReactNode }) {
  // Its links sit with the row, above the next row's hairline.
  return (
    <div data-setting={id} className={cn("flex flex-col", relatedOf(id).length > 0 && "pb-m")}>
      {children}
      <SeeAlso of={id} />
    </div>
  );
}

/**
 * A row's name and, behind a small « i », what it does in a sentence (Téo,
 * 2026-12-02: the row says the minimum, the rest under the pointer). The
 * sentence is the « i »'s accessible name too.
 */
export function InfoLabel({ children, info }: { children: string; info: string }) {
  return (
    <span className="inline-flex items-center gap-xxs">
      {children}
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              tabIndex={0}
              aria-label={info}
              className="inline-flex corner-full font-regular text-cte-text-muted focus-ring"
            />
          }
        >
          <InfoIcon />
        </TooltipTrigger>
        <TooltipPopup className="max-w-[20rem]">{info}</TooltipPopup>
      </Tooltip>
    </span>
  );
}
