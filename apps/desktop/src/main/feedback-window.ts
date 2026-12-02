import { randomBytes } from "node:crypto";
import { app, BrowserWindow, nativeTheme, session, type Session } from "electron";
import {
  FEEDBACK_HOST,
  FEEDBACK_PARTITION,
  FEEDBACK_SCHEME,
  FEEDBACK_URL,
  feedbackCsp,
  feedbackPage,
  feedbackRequestGuard,
} from "./feedback-page";
import { log } from "./log";
import type { Language } from "../shared/language";

// « Signaler un problème… » (ADR 051): Gleap in a window of its own, made
// only when the person asks. It shares nothing with Sondine's window: another
// session (partition), no preload, sandboxed, isolated, and a page that
// reaches Gleap only. Nothing of Gleap loads before that click.

export interface FeedbackTexts {
  readonly title: string;
  readonly unreachable: string;
}

let prepared: Session | null = null;
/** The page's language and texts, as of the last opening: they follow a change of language. */
let shown: { readonly language: Language; readonly texts: FeedbackTexts } = {
  language: "en",
  texts: { title: "", unreachable: "" },
};

/** The partition's rules, set once, before its first page. */
function feedbackSession(): Session {
  if (prepared !== null) return prepared;
  const own = session.fromPartition(FEEDBACK_PARTITION);
  own.protocol.handle(FEEDBACK_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== FEEDBACK_HOST || url.pathname !== "/" || request.method !== "GET")
      return new Response(null, { status: 404 });
    const nonce = randomBytes(18).toString("base64");
    return new Response(feedbackPage({ nonce, language: shown.language, ...shown.texts }), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": feedbackCsp(nonce),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  });
  // No camera, microphone, screen, notifications or location: the form is
  // typed, and a file is chosen in the open panel.
  own.setPermissionRequestHandler((_contents, permission, callback) => {
    log.warn("feedback.permission-denied", { permission });
    callback(false);
  });
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  own.on("will-download", (event) => event.preventDefault());
  const allowed = feedbackRequestGuard(!app.isPackaged);
  own.webRequest.onBeforeRequest((details, callback) => {
    const ok = allowed(details.url);
    if (!ok) log.warn("feedback.request-blocked", { url: details.url.slice(0, 200) });
    callback({ cancel: !ok });
  });
  prepared = own;
  return own;
}

let current: BrowserWindow | null = null;

/** Opens the window, or brings it forward when it is already open. */
export function openFeedbackWindow(language: Language, texts: FeedbackTexts): void {
  shown = { language, texts };
  if (current !== null && !current.isDestroyed()) {
    current.show();
    current.focus();
    return;
  }
  const own = feedbackSession();
  const window = new BrowserWindow({
    width: 440,
    height: 720,
    minWidth: 380,
    minHeight: 520,
    show: false,
    title: texts.title,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1e" : "#fbfbfb",
    webPreferences: {
      session: own,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      spellcheck: true,
      devTools: !app.isPackaged,
    },
  });
  current = window;
  window.once("ready-to-show", () => window.show());
  window.once("closed", () => {
    if (current === window) current = null;
  });
  log.info("feedback.open", {});
  void window.loadURL(FEEDBACK_URL);
}
