import { renderToStaticMarkup } from "react-dom/server";
import { toast as sonner } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, toastManager, ToastRegion, useToastManager } from "./toast";

function element(markup: string, slot: string): string {
  const start = markup.indexOf(`data-slot="${slot}"`);
  if (start === -1) throw new Error(`no ${slot} in markup`);
  const open = markup.lastIndexOf("<", start);
  return markup.slice(open, markup.indexOf(">", start) + 1);
}

/** The card Sonner was given for a toast, as markup. */
function card(id: string): string {
  const shown = sonner.getToasts().find((toast) => toast.id === id);
  if (shown === undefined || !("jsx" in shown)) throw new Error(`no toast ${id}`);
  return renderToStaticMarkup(shown.jsx);
}

const isShown = (id: string) =>
  sonner.getToasts().some((toast) => toast.id === id && !("dismiss" in toast));

beforeEach(() => {
  vi.useFakeTimers();
  // Sonner dismisses on the next frame.
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

afterEach(() => {
  for (const toast of sonner.getToasts()) toastManager.close(String(toast.id));
  vi.runAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("toastManager", () => {
  it("is what useToastManager returns", () => {
    expect(useToastManager()).toBe(toastManager);
  });

  it("lays out the title, description, action and close on one row", () => {
    const id = toastManager.add({
      title: "Retiré des engagements",
      description: "Envoyer le devis à Camille",
      actionProps: { children: "Annuler" },
    });
    const markup = card(id);
    expect(element(markup, "toast-content")).toContain("flex items-center gap-xs");
    expect(element(markup, "toast-title")).toContain("font-medium text-body-s");
    expect(markup).toContain("Retiré des engagements</p>");
    expect(element(markup, "toast-description")).toContain("text-neutral-7");
    expect(markup).toContain("Envoyer le devis à Camille</p>");
    expect(element(markup, "toast-action")).toContain('data-variant="secondary"');
    expect(markup).toContain(">Annuler</span>");
    const close = element(markup, "toast-close");
    expect(close).toContain('data-variant="ghost"');
    expect(close).toContain('data-size="icon"');
    expect(markup.slice(markup.indexOf('data-slot="toast-close"'))).toContain('data-slot="icon"');
  });

  it("leaves out the description and the action when there are none", () => {
    const markup = card(toastManager.add({ title: "Conversation enregistrée" }));
    expect(markup).not.toContain("toast-description");
    expect(markup).not.toContain("toast-action");
    expect(markup).toContain('data-slot="toast-close"');
  });

  it("closes after its timeout, 5 s by default, and says so once", () => {
    const onClose = vi.fn();
    const id = toastManager.add({ title: "Copié", onClose });
    vi.advanceTimersByTime(4999);
    expect(onClose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(isShown(id)).toBe(false);
    toastManager.close(id);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays without a timeout", () => {
    const onClose = vi.fn();
    const id = toastManager.add({ title: "Écoute en pause", timeout: 0, onClose });
    vi.advanceTimersByTime(60_000);
    expect(onClose).not.toHaveBeenCalled();
    expect(isShown(id)).toBe(true);
  });

  it("updates the toast with the same id instead of adding one", () => {
    const first = vi.fn();
    toastManager.add({ id: "undo", title: "Retiré des engagements", onClose: first });
    toastManager.add({ id: "undo", title: "Ajouté aux engagements", timeout: 1000 });
    expect(sonner.getToasts().filter((toast) => toast.id === "undo")).toHaveLength(1);
    expect(card("undo")).toContain("Ajouté aux engagements");
    vi.advanceTimersByTime(1000);
    // The update replaced the first toast's callback and timer.
    expect(first).not.toHaveBeenCalled();
  });

  it("closes from code, and a toast added again with that id starts afresh", () => {
    const first = vi.fn();
    const second = vi.fn();
    toastManager.add({ id: "elsewhere", title: "Annulé ailleurs", onClose: first });
    toastManager.close("elsewhere");
    expect(first).toHaveBeenCalledTimes(1);
    toastManager.add({ id: "elsewhere", title: "Annulé ailleurs", onClose: second });
    // Past the frame the dismissal waited for.
    vi.advanceTimersByTime(100);
    expect(isShown("elsewhere")).toBe(true);
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4900);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });
});

describe("ToastRegion", () => {
  it("renders Sonner's region with its label", () => {
    const markup = renderToStaticMarkup(
      <ToastRegion closeLabel="Fermer" regionLabel="Notifications" />,
    );
    expect(markup).toContain('data-slot="toast-region"');
    expect(markup).toContain('aria-label="Notifications"');
    expect(markup).toContain('aria-live="polite"');
  });

  it("lets the provider render its children (the region is portalled)", () => {
    const markup = renderToStaticMarkup(
      <ToastProvider closeLabel="Fermer" regionLabel="Notifications">
        <p>Contenu</p>
      </ToastProvider>,
    );
    expect(markup).toContain("<p>Contenu</p>");
  });
});
