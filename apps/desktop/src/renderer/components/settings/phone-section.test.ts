import type { PhonePairing, PhoneStatus } from "@sondine/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { parseHTML } from "linkedom";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IPHONE_APP_STORE_URL } from "../../../shared/iphone-app";

// « Appairer un iPhone »: « Pas encore l'app ? » puts the App Store's QR in
// the pairing code's place, and leaves the pairing as it is. The dialog's
// parts are plain elements; a QR shows the text it encodes.

const answers = vi.hoisted(() => [] as unknown[]);

vi.mock("../../core/orpc", () => ({
  errorMessage: String,
  orpc: {
    phone: {
      status: { queryKey: () => ["phone"] },
      answer: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: async (input: unknown) => {
            answers.push(input);
            return null;
          },
        }),
      },
    },
  },
}));

vi.mock("@sondine/ui/components/dialog", () => {
  const plain =
    (tag: string) =>
    ({ children, open }: { children?: ReactNode; open?: boolean }) =>
      open === false ? null : createElement(tag, null, children);
  return {
    Dialog: plain("div"),
    DialogPopup: plain("div"),
    DialogTitle: plain("h2"),
    DialogDescription: plain("p"),
    DialogFooter: plain("div"),
    DialogCornerClose: () => null,
  };
});

vi.mock("@sondine/ui/components/button", () => ({
  Button: (props: { onClick?: () => void; children: ReactNode }) =>
    createElement("button", { onClick: props.onClick }, props.children),
}));

vi.mock("@sondine/ui/components/qr-code", () => ({
  QrCode: ({ value, label }: { value: string; label: string }) =>
    createElement("figure", { "data-value": value, "aria-label": label }),
}));

vi.mock("../shell/loading-screen", () => ({ Loading: () => null }));

const { m } = await import("../../paraglide/messages.js");
const { PairingDialog } = await import("./phone-section");

const PAIR_URL = "sondine://pair?token=t";

const status = (pairing: PhonePairing): PhoneStatus => ({
  enabled: true,
  tailnet: false,
  available: true,
  relay: { phase: "listening", port: 4_000, problem: null },
  serviceName: "Sondine abcd",
  pairing,
  phones: [],
});

const waiting = (): PhonePairing => ({
  phase: "waiting",
  url: PAIR_URL,
  expiresAtMs: Date.now() + 5 * 60_000,
  deviceName: null,
  digits: null,
});

let root: Root;
let document: Document;

function render(current: PhoneStatus): void {
  root.render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(PairingDialog, {
        open: true,
        status: current,
        opening: { pending: false, failed: false },
        onStart: () => undefined,
        onClose: () => undefined,
      }),
    ),
  );
}

async function mount(current: PhoneStatus): Promise<void> {
  const dom = parseHTML("<!doctype html><html><body><div></div></body></html>");
  ({ document } = dom);
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", document);
  const container = document.querySelector("div");
  if (container === null) throw new Error("no container");
  root = createRoot(container);
  render(current);
  await vi.waitFor(() => expect(text()).not.toBe(""));
}

const text = () => document.body.textContent ?? "";
const qr = () => document.querySelector("figure")?.getAttribute("data-value");

function press(label: string): void {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
  if (button === undefined) throw new Error(`no button ${label}`);
  button.click();
}

afterEach(async () => {
  root.unmount();
  answers.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.unstubAllGlobals();
});

describe("a phone without the app", () => {
  it("sees the App Store's QR in the code's place, then the pairing code again", async () => {
    await mount(status(waiting()));
    expect(qr()).toBe(PAIR_URL);
    press(m.settings_phone_pair_no_app());
    await vi.waitFor(() => expect(qr()).toBe(IPHONE_APP_STORE_URL));
    expect(text()).toContain(m.settings_phone_pair_store_scan());
    expect(text()).not.toContain(m.settings_phone_pair_scan());
    const link = document.querySelector("a");
    expect(link?.getAttribute("href")).toBe(IPHONE_APP_STORE_URL);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.textContent).toBe(m.settings_phone_pair_store_open());

    press(m.settings_phone_pair_store_back());
    await vi.waitFor(() => expect(qr()).toBe(PAIR_URL));
    expect(text()).toContain(m.settings_phone_pair_scan());
    // The pairing was never touched.
    expect(answers).toEqual([]);
  });

  it("gives way to a phone that asks to pair", async () => {
    await mount(status(waiting()));
    press(m.settings_phone_pair_no_app());
    await vi.waitFor(() => expect(qr()).toBe(IPHONE_APP_STORE_URL));
    render(
      status({
        ...waiting(),
        phase: "asked",
        deviceName: "iPhone de Téo",
        digits: "123456",
      }),
    );
    await vi.waitFor(() => expect(text()).toContain("123 456"));
    expect(text()).toContain(m.settings_phone_pair_asked({ name: "iPhone de Téo" }));
    expect(qr()).toBeUndefined();
  });
});
