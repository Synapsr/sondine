import { describe, expect, it } from "vitest";
import { PRODUCTION_CSP_HEADER } from "../shared/csp";
import {
  FEEDBACK_URL,
  GLEAP_PROJECT_ID,
  GLEAP_SDK,
  feedbackCsp,
  feedbackPage,
  feedbackRequestGuard,
  gleapSettings,
} from "./feedback-page";
import { requestGuard } from "./url-guard";

describe("Gleap's window (ADR 051)", () => {
  it("loads one version of the SDK, its bytes pinned", () => {
    expect(GLEAP_SDK.url).toMatch(/^https:\/\/sdk\.gleap\.io\/\d+\.\d+\.\d+\/index\.js$/);
    expect(GLEAP_SDK.integrity).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
    const page = feedbackPage({ nonce: "n0nce", language: "fr", title: "T", unreachable: "U" });
    expect(page).toContain(
      `<script nonce="n0nce" src="${GLEAP_SDK.url}" integrity="${GLEAP_SDK.integrity}" crossorigin="anonymous">`,
    );
    expect(page).not.toContain("/latest/");
    expect(page).toContain(`Gleap.initialize("${GLEAP_PROJECT_ID}")`);
  });

  it("sends Gleap nothing it was not given: no logs, replays, page views, device data or identity", () => {
    const settings = gleapSettings("en");
    for (const call of [
      "Gleap.disableConsoleLogOverwrite();",
      'Gleap.setNetworkLogsBlacklist(["/"]);',
      'Gleap.setReplayOptions({ blockSelector: "body", maskAllInputs: true });',
      "Gleap.setDisableEnvData(true);",
      "Gleap.setDisablePageTracking(true);",
      "Gleap.setCaptureEnabled(false);",
      "Gleap.setRemoteLogCollectionEnabled(false);",
      "Gleap.setUseCookies(false);",
      'Gleap.setLanguage("en");',
    ])
      expect(settings).toContain(call);
    const page = feedbackPage({ nonce: "n", language: "en", title: "T", unreachable: "U" });
    expect(page).not.toMatch(/identify|setUserJwt|startNetworkLogger/);
    // Settings first, then the start.
    expect(page.indexOf("disableConsoleLogOverwrite")).toBeLessThan(page.indexOf("initialize("));
  });

  it("lets the page run its own scripts by nonce and reach Gleap only", () => {
    const csp = feedbackCsp("abc");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'nonce-abc' https://*.gleap.io https://*.gleap.ai;");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toContain(
      "connect-src https://*.gleap.io https://*.gleap.ai wss://*.gleap.io wss://*.gleap.ai;",
    );
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/sondine-media|sondine:/);
  });

  it("cancels every request but its page and Gleap's hosts", () => {
    const guard = feedbackRequestGuard(false);
    expect(guard(FEEDBACK_URL)).toBe(true);
    expect(guard(GLEAP_SDK.url)).toBe(true);
    expect(guard("https://api.gleap.io/sessions")).toBe(true);
    expect(guard("wss://ws.gleap.io/?gleapId=x")).toBe(true);
    expect(guard("https://api.us.gleap.ai/sessions")).toBe(true);
    expect(guard("data:image/png;base64,AA")).toBe(true);
    expect(guard("blob:sondine-feedback://gleap/1")).toBe(true);
    for (const url of [
      "http://api.gleap.io/sessions",
      "https://api.gleap.io:8443/",
      "https://gleap.io.example.com/",
      "https://evilgleap.io/",
      "https://example.com/",
      "sondine://app/index.html",
      "sondine-media://episode/3?g=1",
      "sondine-feedback://other/",
      "file:///etc/passwd",
      "devtools://devtools/bundled/inspector.html",
    ])
      expect(guard(url), url).toBe(false);
    expect(feedbackRequestGuard(true)("devtools://devtools/bundled/inspector.html")).toBe(true);
  });

  it("stays out of Sondine's window: its session and policy refuse Gleap", () => {
    for (const guard of [requestGuard(undefined), requestGuard("http://localhost:5173")]) {
      expect(guard(GLEAP_SDK.url)).toBe(false);
      expect(guard("https://api.gleap.io/sessions")).toBe(false);
      expect(guard(FEEDBACK_URL)).toBe(false);
    }
    expect(PRODUCTION_CSP_HEADER).not.toContain("gleap");
  });

  it("escapes the texts it shows", () => {
    const page = feedbackPage({ nonce: "n", language: "fr", title: "<b>", unreachable: 'a"b' });
    expect(page).toContain("<title>&#60;b&#62;</title>");
    expect(page).toContain("a&#34;b");
  });
});
