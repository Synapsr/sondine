import type { ChatChoice, ChatProvider, ChatStatus } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@sondine/ui/components/menu";
import { ChevronDownIcon } from "@sondine/ui/icon";
import { m } from "../../paraglide/messages.js";

// The model and how hard it thinks, for the next message (ADR 027): the
// models the signed-in CLI offers, and the effort levels of the one chosen.
// Two small controls side by side at the foot of the box (Téo, 2026-12-01:
// one menu stacking both, with the CLI's English descriptions, took the
// panel's height), each a menu of one line per choice.

type Model = ChatProvider["models"][number];

const EFFORTS: Readonly<Record<string, () => string>> = {
  low: m.chat_effort_low,
  medium: m.chat_effort_medium,
  high: m.chat_effort_high,
  xhigh: m.chat_effort_xhigh,
  max: m.chat_effort_max,
};

export const effortLabel = (effort: string) => EFFORTS[effort]?.() ?? effort;

/**
 * The version the CLI puts first in a model's description (« Opus 5.5 ·
 * Best for… » gives « 5.5 »); null when it says none.
 */
export function modelVersion(model: Pick<Model, "name" | "description">): string | null {
  const head = model.description?.split(" · ")[0]?.trim() ?? "";
  if (!head.startsWith(`${model.name} `)) return null;
  const version = head.slice(model.name.length).trim();
  return /^\d[\w.-]*$/u.test(version) ? version : null;
}

/** The providers on that « Demander » may use: never one that writes the journal alone (Codex, ADR 063). */
export function discussingProviders(status: ChatStatus | undefined): ChatProvider[] {
  const journalOnly = new Set(
    (status?.available ?? []).filter((one) => one.journalOnly).map((one) => one.id),
  );
  return (status?.providers ?? []).filter((provider) => !journalOnly.has(provider.id));
}

/**
 * The choice to start from: the provider last chosen when it is still on
 * (else Claude, else the first one on), then its last model when it still
 * exists, else the one Sondine recommends when the CLI offers it (Sonnet,
 * ADR 028), else the provider's default. A choice the user made is never
 * replaced.
 */
export function initialChoice(
  providers: readonly ChatProvider[],
  last: ChatChoice | null,
): ChatChoice | null {
  const provider =
    providers.find((candidate) => candidate.id === last?.provider) ??
    providers.find((candidate) => candidate.id === "claude") ??
    providers[0];
  if (provider === undefined) return null;
  return choiceFor(provider, last?.provider === provider.id ? last : null);
}

/** A provider's choice: its last model when it still exists, else the recommended, else its default. */
function choiceFor(provider: ChatProvider, last: ChatChoice | null): ChatChoice | null {
  const model =
    provider.models.find((candidate) => candidate.id === last?.model) ??
    provider.models.find((candidate) => candidate.recommendation === "recommended") ??
    provider.models.find((candidate) => candidate.isDefault) ??
    provider.models[0];
  if (model === undefined) return null;
  const effort =
    last !== null &&
    last.model === model.id &&
    last.effort !== null &&
    model.efforts.includes(last.effort)
      ? last.effort
      : model.defaultEffort;
  return { provider: provider.id, model: model.id, effort };
}

/** Another model: the effort carries over when the new model takes it, else its default. */
export function withModel(choice: ChatChoice, model: Model): ChatChoice {
  const effort =
    choice.effort !== null && model.efforts.includes(choice.effort)
      ? choice.effort
      : model.defaultEffort;
  return { ...choice, model: model.id, effort };
}

/** Sondine's word on a model, beside its version in the menu (ADR 063). */
function modelDetail(model: Model): string | undefined {
  const mark =
    model.recommendation === "recommended"
      ? `★ ${m.chat_model_recommended()}`
      : model.recommendation === "not-recommended"
        ? m.chat_model_not_recommended()
        : null;
  const parts = [modelVersion(model), mark].filter((part) => part !== null);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/** A model's name, with the star when Sondine recommends it. */
export const modelName = (model: Pick<Model, "name" | "recommendation">) =>
  model.recommendation === "recommended" ? `${model.name} ★` : model.name;

/**
 * The composer's triggers: compact at the foot of the box, muted, one line,
 * their chevron; in Settings ▸ IA, the rows' secondary buttons.
 */
const triggerClassName = {
  composer: "gap-xxs px-xs py-xxs text-body-s text-cte-text-muted",
  row: "gap-xxs",
} as const;

/**
 * Provider, then model, then effort (ADR 063, as T3 Code's composer): the
 * provider's menu only when more than one is on; another provider starts
 * from its own recommended model.
 */
export function ModelPicker({
  providers,
  choice,
  onChange,
  disabled,
  place = "composer",
  unavailable = null,
}: {
  /** The providers turned on and ready. */
  providers: readonly ChatProvider[];
  choice: ChatChoice;
  onChange: (choice: ChatChoice) => void;
  disabled: boolean;
  place?: "composer" | "row";
  /**
   * The name of the choice's provider when it is not among `providers` (off,
   * not answering): shown as it is, never another in its place; its menu
   * offers the others. Null hides the picker then.
   */
  unavailable?: string | null;
}) {
  const provider = providers.find((candidate) => candidate.id === choice.provider);
  if (provider === undefined && unavailable === null) return null;
  const name = provider?.name ?? unavailable ?? "";
  const model = provider?.models.find((candidate) => candidate.id === choice.model);
  const trigger = (
    <Button
      variant={place === "composer" ? "ghost" : "secondary"}
      className={triggerClassName[place]}
    />
  );
  return (
    // Apart, never touching (Téo, 2026-12-03): wider in a settings row than in the box.
    <div className={cn("flex min-w-0 items-center", place === "row" ? "gap-xs" : "gap-xxs")}>
      {providers.length < 2 && provider !== undefined ? null : (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            aria-label={m.chat_provider_trigger({ provider: name })}
            render={trigger}
          >
            <span className="truncate">{name}</span>
            <ChevronDownIcon className="shrink-0" />
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuGroup>
              <MenuGroupLabel>{m.chat_provider_group()}</MenuGroupLabel>
              <MenuRadioGroup
                value={choice.provider}
                onValueChange={(id: string) => {
                  const next = providers.find((candidate) => candidate.id === id);
                  const fresh = next === undefined ? null : choiceFor(next, null);
                  if (fresh !== null) onChange(fresh);
                }}
              >
                {providers.map((candidate) => (
                  <MenuRadioItem key={candidate.id} value={candidate.id} label={candidate.name}>
                    {candidate.name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      )}
      {provider === undefined ? null : (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            aria-label={m.chat_model_trigger({ model: model?.name ?? choice.model })}
            render={trigger}
          >
            <span className="truncate">
              {model === undefined ? choice.model : modelName(model)}
            </span>
            <ChevronDownIcon className="shrink-0" />
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuGroup>
              <MenuGroupLabel>{m.chat_model_group()}</MenuGroupLabel>
              <MenuRadioGroup
                value={choice.model}
                onValueChange={(id: string) => {
                  const next = provider.models.find((candidate) => candidate.id === id);
                  if (next !== undefined) onChange(withModel(choice, next));
                }}
              >
                {provider.models.map((candidate) => (
                  <MenuRadioItem
                    key={candidate.id}
                    value={candidate.id}
                    label={candidate.name}
                    detail={modelDetail(candidate)}
                  >
                    {candidate.name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      )}
      {model === undefined || model.efforts.length === 0 || choice.effort === null ? null : (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            aria-label={m.chat_effort_trigger({ effort: effortLabel(choice.effort) })}
            render={trigger}
          >
            <span className="truncate">{effortLabel(choice.effort)}</span>
            <ChevronDownIcon className="shrink-0" />
          </MenuTrigger>
          <MenuPopup align="start" side="top">
            <MenuGroup>
              <MenuGroupLabel>{m.chat_effort_group()}</MenuGroupLabel>
              <MenuRadioGroup
                value={choice.effort}
                onValueChange={(effort: string) => onChange({ ...choice, effort })}
              >
                {model.efforts.map((effort) => (
                  <MenuRadioItem key={effort} value={effort}>
                    {effortLabel(effort)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
