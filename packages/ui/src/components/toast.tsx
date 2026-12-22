import {
  createContext,
  type MouseEvent,
  type ReactNode,
  use,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Toaster, toast as sonner } from "sonner";
import { XIcon } from "../icon";
import { cn } from "../lib/cn";
import { usePortalContainer } from "../theme/portal-container";
import { Button } from "./button";

// Sondine Toast. Sonner owns the stack: toasts pile up behind the newest at
// the bottom right and spread out under the pointer or the keyboard focus
// (F6 reaches them), and a swipe dismisses one. Sonner's own stylesheet
// (index.css) only places them; each toast is a popover surface (neutral-1
// light, neutral-2 dark, M radius) with its text, its action and a close
// button on one row, moving on the large curve. The timers are kept here,
// not in Sonner, so that they also wait while the keyboard is in a toast and
// while the window is in the background.

/** How long a toast stays without `timeout`, in milliseconds. */
const DEFAULT_TIMEOUT = 5000;

export interface ToastActionProps {
  /** The action's label. */
  children: ReactNode;
  /** Runs before the toast closes; `event.preventDefault()` keeps it open. */
  onClick?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}

export interface ToastOptions {
  /** A toast with the id of one on screen updates it instead of adding another. */
  id?: string | undefined;
  title: ReactNode;
  description?: ReactNode | undefined;
  /** Milliseconds before it closes by itself; 0 keeps it until closed. */
  timeout?: number | undefined;
  /** One secondary button at the end of the row. */
  actionProps?: ToastActionProps | undefined;
  /** Runs once when the toast closes, however it closes; not when it is updated. */
  onClose?: (() => void) | undefined;
  /** The `ToastRegion` that shows it, when not the app's. */
  toasterId?: string | undefined;
}

export interface ToastManager {
  /** Shows a toast, or updates the one with the same id; returns its id. */
  add: (options: ToastOptions) => string;
  close: (id: string) => void;
}

interface LiveToast {
  /** Milliseconds left; Infinity for none. */
  remaining: number;
  started: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  onClose: (() => void) | undefined;
}

const live = new Map<string, LiveToast>();
/** Why the timers wait: the pointer, the focus or the window, per region. */
const holds = new Set<string>();
let created = 0;

function start(id: string, entry: LiveToast) {
  if (holds.size > 0 || entry.remaining === Infinity || entry.timer !== undefined) return;
  entry.started = Date.now();
  entry.timer = setTimeout(() => toastManager.close(id), entry.remaining);
}

function hold(reason: string, on: boolean) {
  const held = holds.size > 0;
  if (on) holds.add(reason);
  else holds.delete(reason);
  if (held === holds.size > 0) return;
  for (const [id, entry] of live) {
    if (!held) {
      if (entry.timer === undefined) continue;
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.remaining -= Date.now() - entry.started;
    } else start(id, entry);
  }
}

/** Forgets a toast once, whichever way it left (the guard skips a newer one with its id). */
function finish(id: string, entry: LiveToast) {
  if (live.get(id) !== entry) return;
  live.delete(id);
  clearTimeout(entry.timer);
  entry.onClose?.();
}

/** The app's toasts, from anywhere: React or not. */
export const toastManager: ToastManager = {
  add({ id = `toast-${++created}`, timeout = DEFAULT_TIMEOUT, onClose, toasterId, ...content }) {
    const previous = live.get(id);
    if (previous !== undefined) clearTimeout(previous.timer);
    const entry: LiveToast = {
      remaining: timeout === 0 ? Infinity : timeout,
      started: 0,
      timer: undefined,
      onClose,
    };
    live.set(id, entry);
    sonner.custom(() => <ToastCard id={id} {...content} />, {
      id,
      duration: Infinity,
      // Sonner's own ways out: a swipe, or the close of an older toast with this id.
      onDismiss: () => finish(id, entry),
      ...(toasterId === undefined ? {} : { toasterId }),
    });
    start(id, entry);
    return id;
  },
  close(id) {
    const entry = live.get(id);
    if (entry !== undefined) finish(id, entry);
    sonner.dismiss(id);
  },
};

/** The toast manager, for components (the same object everywhere). */
export function useToastManager(): ToastManager {
  return toastManager;
}

const CloseLabelContext = createContext("");

interface ToastCardProps extends Pick<ToastOptions, "title" | "description" | "actionProps"> {
  id: string;
}

function ToastCard({ id, title, description, actionProps }: ToastCardProps) {
  const closeLabel = use(CloseLabelContext);
  return (
    <div data-slot="toast-content" className="flex items-center gap-xs">
      <div className="min-w-0 flex-1 py-xxs">
        <p
          data-slot="toast-title"
          className="m-zero text-neutral-10 font-body font-medium text-body-s"
        >
          {title}
        </p>
        {description === undefined ? null : (
          <p
            data-slot="toast-description"
            className="m-zero text-neutral-7 font-body font-regular text-body-s"
          >
            {description}
          </p>
        )}
      </div>
      {actionProps === undefined ? null : (
        <Button
          data-slot="toast-action"
          variant="secondary"
          className="shrink-0"
          onClick={(event) => {
            actionProps.onClick?.(event);
            if (!event.defaultPrevented) toastManager.close(id);
          }}
        >
          {actionProps.children}
        </Button>
      )}
      <Button
        data-slot="toast-close"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label={closeLabel}
        onClick={() => toastManager.close(id)}
      >
        <XIcon />
      </Button>
    </div>
  );
}

// Sonner sets the stack's data attributes and positions; these classes draw
// the surface and replace its timing with the large curve. Behind the front
// toast, a collapsed toast shows only its surface.
const toastClassName = cn(
  "w-(--width) corner-m bg-neutral-1 py-xs ps-m pe-xs text-neutral-10 shadow-m ring-s ring-neutral-4-transparent dark:bg-neutral-2",
  "font-body font-regular text-body-s",
  "focus-ring",
  "transition-[transform,opacity,height] duration-motion-large ease-motion-large",
  "*:transition-opacity *:duration-motion-large *:ease-motion-large",
  "data-[expanded=false]:data-[front=false]:*:opacity-0",
);

export interface ToastRegionProps {
  /** Accessible name of each toast's close button, such as "Fermer". */
  closeLabel: string;
  /** Accessible name of the notification region, such as "Notifications". */
  regionLabel: string;
  /** Shows the toasts added with this `toasterId` only; the app's region has none. */
  id?: string | undefined;
  /** Keeps the stack spread out. */
  expand?: boolean | undefined;
  /** Distance from the corner; L by default. */
  offset?: string | undefined;
}

/** The notification region: Sonner's stack, in the bottom-right corner (its default). */
export function ToastRegion({
  closeLabel,
  regionLabel,
  id,
  expand = false,
  offset = "var(--space-l)",
}: ToastRegionProps) {
  const region = useRef<HTMLDivElement>(null);
  const key = useId();
  const [focused, setFocused] = useState(false);
  // Read from the document, not from the region's own events: a toast that
  // leaves under the pointer or with the focus sends neither a leave nor a blur.
  useEffect(() => {
    const element = region.current;
    if (element === null) return;
    const syncFocus = () => {
      const inside = element.contains(document.activeElement);
      setFocused(inside);
      hold(`focus ${key}`, inside);
    };
    const syncWindow = () => hold(`window ${key}`, !document.hasFocus());
    const over = (event: PointerEvent) =>
      hold(`pointer ${key}`, event.target instanceof Node && element.contains(event.target));
    const out = (event: PointerEvent) => {
      if (event.relatedTarget === null) hold(`pointer ${key}`, false);
    };
    // During a focusout the focus has not landed yet.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(pending);
      pending = setTimeout(syncFocus);
    };
    const removed = new MutationObserver(syncFocus);
    removed.observe(element, { childList: true, subtree: true });
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", syncFocus);
    document.addEventListener("focusout", later);
    window.addEventListener("focus", syncWindow);
    window.addEventListener("blur", syncWindow);
    syncFocus();
    syncWindow();
    return () => {
      clearTimeout(pending);
      removed.disconnect();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", syncFocus);
      document.removeEventListener("focusout", later);
      window.removeEventListener("focus", syncWindow);
      window.removeEventListener("blur", syncWindow);
      for (const reason of ["focus", "window", "pointer"]) hold(`${reason} ${key}`, false);
    };
  }, [key]);
  return (
    <CloseLabelContext value={closeLabel}>
      <div ref={region} data-slot="toast-region" className="contents">
        <Toaster
          {...(id === undefined ? {} : { id })}
          hotkey={["F6"]}
          customAriaLabel={regionLabel}
          expand={expand || focused}
          offset={offset}
          className="z-50"
          toastOptions={{ unstyled: true, className: toastClassName }}
        />
      </div>
    </CloseLabelContext>
  );
}

export interface ToastProviderProps extends Omit<ToastRegionProps, "id" | "expand" | "offset"> {
  children?: ReactNode;
}

/** Wrap the app once: renders the app's notification region in the theme's portal container. */
export function ToastProvider({ children, ...props }: ToastProviderProps) {
  const container = usePortalContainer();
  // undefined: no container in scope, so <body>; null: it is mounting.
  const target =
    container === undefined && typeof document !== "undefined" ? document.body : container;
  return (
    <>
      {children}
      {target === null || target === undefined
        ? null
        : createPortal(<ToastRegion {...props} />, target)}
    </>
  );
}
