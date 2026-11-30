import type { TrayLocale } from "./tray-state";
import { originOf, type UrlGuard } from "./url-guard";

// Gleap's form and chat, in a window of its own (ADR 051). Its page is served
// by main from a private scheme, in a session of its own: no preload, no
// bridge, nothing of Sondine's memory, and a policy that lets it reach Gleap
// only. No Electron import, so the rules are unit-tested.

export const FEEDBACK_SCHEME = "sondine-feedback";
export const FEEDBACK_HOST = "gleap";
export const FEEDBACK_URL = `${FEEDBACK_SCHEME}://${FEEDBACK_HOST}/`;
/** Its own storage: Gleap's anonymous session, so a conversation can go on. */
export const FEEDBACK_PARTITION = "persist:gleap";

/** A client key: it identifies the project, not a person (ADR 051). */
export const GLEAP_PROJECT_ID = "1lnajivp0AIKrtEpxzL2b5uyUe5qX3VP";

/** One version, its bytes checked by the browser (Subresource Integrity). */
export const GLEAP_SDK = {
  url: "https://sdk.gleap.io/19.9.1/index.js",
  integrity: "sha384-rV+ZHom949BUknhjCMoY1/dKnaLdzZnFasld2ceCHUB9et7+JnpIZNGxu0x3LtT9",
} as const;

/** Gleap's hosts, as its CSP guide lists them: EU and US regions. */
const GLEAP_HOSTS = ["https://*.gleap.io", "https://*.gleap.ai"] as const;
const GLEAP_SOCKETS = ["wss://*.gleap.io", "wss://*.gleap.ai"] as const;

/** The page's policy: its own scripts by nonce, Gleap for everything else. */
export function feedbackCsp(nonce: string): string {
  const gleap = GLEAP_HOSTS.join(" ");
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' ${gleap}`,
    `style-src 'unsafe-inline' ${gleap}`,
    `font-src ${gleap} data:`,
    `connect-src ${gleap} ${GLEAP_SOCKETS.join(" ")}`,
    `frame-src ${gleap}`,
    `img-src ${gleap} data: blob:`,
    `media-src ${gleap} blob:`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The Gleap hosts' names, at any depth: `api.gleap.io`, `ws.us.gleap.ai`. */
const isGleapHost = (host: string) => /(^|\.)gleap\.(io|ai)$/.test(host);

/**
 * Requests the window's session may make: its page, Gleap over HTTPS and
 * WebSocket, and the data and blob URLs the widget makes itself. Anything
 * else, other sites included, is cancelled.
 */
export function feedbackRequestGuard(development: boolean): UrlGuard {
  return (url) => {
    if (url.startsWith("data:") || url.startsWith("blob:")) return true;
    if (development && url.startsWith("devtools://")) return true;
    if (originOf(url) === `${FEEDBACK_SCHEME}://${FEEDBACK_HOST}`) return true;
    try {
      const parsed = new URL(url);
      return (
        (parsed.protocol === "https:" || parsed.protocol === "wss:") &&
        parsed.port === "" &&
        isGleapHost(parsed.hostname)
      );
    } catch {
      return false;
    }
  };
}

/**
 * Gleap's settings, before it starts: nothing reaches Gleap but what the
 * person writes, attaches or answers in its form. No console or network
 * logs, no replays (a recording would show a blank page), no page views,
 * no device data, no capture on request, no identity (Sondine has no account).
 * Shared word for word with the site (ADR 051).
 */
export function gleapSettings(language: TrayLocale): string {
  return [
    "Gleap.disableConsoleLogOverwrite();",
    // Matched as a substring of each URL: every request is left out.
    'Gleap.setNetworkLogsBlacklist(["/"]);',
    'Gleap.setReplayOptions({ blockSelector: "body", maskAllInputs: true });',
    "Gleap.setDisableEnvData(true);",
    "Gleap.setDisablePageTracking(true);",
    "Gleap.setCaptureEnabled(false);",
    "Gleap.setRemoteLogCollectionEnabled(false);",
    "Gleap.setUseCookies(false);",
    `Gleap.setLanguage(${JSON.stringify(language)});`,
  ].join("\n");
}

/** The page: the pinned SDK, then Gleap opened at once, the window closed with it. */
export function feedbackPage(options: {
  readonly nonce: string;
  readonly language: TrayLocale;
  readonly title: string;
  /** Shown when Gleap cannot be reached (offline, or its script changed). */
  readonly unreachable: string;
}): string {
  const { nonce, language, title, unreachable } = options;
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>html,body{margin:0;height:100%;background:Canvas;color-scheme:light dark;font:13px system-ui}p{margin:24px}</style>
<script nonce="${nonce}" src="${GLEAP_SDK.url}" integrity="${GLEAP_SDK.integrity}" crossorigin="anonymous"></script>
</head>
<body>
<p id="unreachable" hidden>${escapeHtml(unreachable)}</p>
<script nonce="${nonce}">
if (typeof Gleap === "undefined") {
  document.getElementById("unreachable").hidden = false;
} else {
${gleapSettings(language)}
Gleap.showFeedbackButton(false);
Gleap.on("initialized", () => Gleap.open());
Gleap.on("close", () => window.close());
Gleap.initialize(${JSON.stringify(GLEAP_PROJECT_ID)});
}
</script>
</body>
</html>
`;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
