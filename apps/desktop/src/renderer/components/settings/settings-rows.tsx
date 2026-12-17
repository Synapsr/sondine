import { cn } from "@sondine/ui";
import { Switch } from "@sondine/ui/components/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { ChevronRightIcon, InfoIcon } from "@sondine/ui/icon";
import { Link } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { errorMessage } from "../../core/orpc";
import type { SettingsPage } from "../../routes/search-params";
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
export const sectionTitleClassName = "font-display font-medium text-body-xl text-cte-text";

/** The part of a page an anchor wraps, its id, and whether a title inside it shows its links. */
interface AnchorScope {
  readonly id: string;
  claimed: boolean;
}

const Anchor = createContext<AnchorScope | null>(null);

/**
 * The anchor whose links a title shows at the right of its line (Téo,
 * 2026-12-02: beside « Dictées », not under the rows): the title's own, or
 * the first title inside a SettingAnchor, decided once, at its first render.
 */
function useAnchorLinks(own: string | undefined, titled: boolean): string | undefined {
  const scope = useContext(Anchor);
  const mine = useRef<boolean | null>(null);
  if (own !== undefined) return own;
  if (scope === null || !titled) return undefined;
  if (mine.current === null) {
    mine.current = !scope.claimed;
    scope.claimed = true;
  }
  return mine.current ? scope.id : undefined;
}

/** Rows that go together, a hairline between two, a title above them when the page has several. */
export function SettingsGroup({
  title,
  hint,
  footer,
  children,
  anchor,
}: {
  /** Where Settings' search lands; its links go at the right of the title. */
  anchor?: string;
  title?: string;
  /** Help beside the title: an InfoTip or a Hint. */
  hint?: ReactNode;
  /** One muted line under the card, for what concerns all its rows. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const links = useAnchorLinks(anchor, title !== undefined);
  return (
    <section
      data-setting={anchor}
      aria-labelledby={title === undefined ? undefined : id}
      className="flex flex-col gap-xs"
    >
      {title === undefined ? null : (
        <div className="flex items-center gap-xxs">
          <h2 id={id} className={sectionTitleClassName}>
            {title}
          </h2>
          {hint}
          <SeeAlso of={links} className="ms-auto justify-end" />
        </div>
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
  align = "center",
}: {
  label: ReactNode;
  description?: ReactNode;
  /**
   * Where the name sits by a control taller than a line (a stack of keys):
   * on its first line, the default control's height, not in its middle.
   */
  align?: "center" | "start";
  /** The switch, the choice or the button, at the row's end. */
  control?: ReactNode;
  /** What shows under the row (a list, a field, a model). */
  children?: ReactNode;
  className?: string;
  /** Where Settings' search lands (settings-index.ts). */
  anchor?: string | undefined;
}) {
  const links = useAnchorLinks(anchor, true);
  return (
    <div data-setting={anchor} className={cn("flex flex-col gap-s py-m", className)}>
      <div
        className={cn(
          "flex flex-wrap gap-x-m gap-y-xs",
          align === "start" ? "items-start" : "items-center",
        )}
      >
        {/* Easy to read (Téo, 2026-12-02): the name in the page's size and weight, its line apart. */}
        <div
          className={cn(
            "flex min-w-[12rem] flex-1 flex-col gap-xxs",
            // The name's line in the middle of a button's: its padding and line, less the name's.
            align === "start" &&
              "pt-[calc((var(--line-s)+var(--space-xs)+var(--space-s)-var(--line-m))/2)]",
          )}
        >
          {/* Its links at the far end of the name's line, by the control (Téo, 2026-12-02). */}
          <span className="flex flex-wrap items-center justify-between gap-x-s gap-y-xxs text-body-m">
            <span>{label}</span>
            <SeeAlso of={links} className="justify-end" />
          </span>
          {description === undefined || description === null ? null : (
            <span className="text-body-s text-cte-text-muted">{description}</span>
          )}
        </div>
        {control === undefined ? null : <div className="flex shrink-0 items-center">{control}</div>}
      </div>
      {children}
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
  info,
}: {
  label: string;
  description?: ReactNode;
  /** What it does in a sentence, behind an « i » by its name. */
  info?: string | undefined;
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
      label={info === undefined ? label : <InfoLabel info={info}>{label}</InfoLabel>}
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

/**
 * A part of a page Settings' search can land on, when it is not one row. Its
 * links go to the first title inside it; under it only when it has none.
 */
export function SettingAnchor({ id, children }: { id: string; children: ReactNode }) {
  const scope = useMemo<AnchorScope>(() => ({ id, claimed: false }), [id]);
  const [untitled, setUntitled] = useState(false);
  useEffect(() => setUntitled(!scope.claimed), [scope]);
  return (
    <Anchor.Provider value={scope}>
      <div
        data-setting={id}
        className={cn("flex flex-col gap-s", untitled && relatedOf(id).length > 0 && "pb-m")}
      >
        {children}
        {untitled ? <SeeAlso of={id} /> : null}
      </div>
    </Anchor.Provider>
  );
}

/** A section's title with its help and, at the right of its line, its anchor's links. */
export function SectionTitle({ id, title, hint }: { id: string; title: string; hint?: ReactNode }) {
  const links = useAnchorLinks(undefined, true);
  return (
    <div className="flex items-center gap-xxs">
      <h2 id={id} className={sectionTitleClassName}>
        {title}
      </h2>
      {hint}
      <SeeAlso of={links} className="ms-auto justify-end" />
    </div>
  );
}

/**
 * A small « i » and, under the pointer, what something does in a sentence
 * (Téo, 2026-12-02: the row says the minimum, the rest under the pointer).
 * The sentence is the « i »'s accessible name too.
 */
export function InfoTip({ info }: { info: string }) {
  return (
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
  );
}

/** A row's name with its InfoTip. */
export function InfoLabel({ children, info }: { children: ReactNode; info: string }) {
  return (
    <span className="inline-flex items-center gap-xxs">
      {children}
      <InfoTip info={info} />
    </span>
  );
}

/**
 * A row that opens a page of its own (Téo, 2026-12-02: a part with many
 * choices gets its page): its name, what it is set to, a chevron; the whole
 * row is the link.
 */
export function SettingsLinkRow({
  label,
  description,
  page,
  anchor,
}: {
  label: string;
  description?: string | undefined;
  page: SettingsPage;
  anchor?: string | undefined;
}) {
  return (
    <Link
      data-setting={anchor}
      to="/settings/$page"
      params={{ page }}
      className="-mx-xs flex items-center gap-m corner-s px-xs py-m control-hover:bg-neutral-2 focus-ring"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-xxs">
        <span className="text-body-m">{label}</span>
        {description === undefined ? null : (
          <span className="text-body-s text-cte-text-muted">{description}</span>
        )}
      </span>
      <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
    </Link>
  );
}
