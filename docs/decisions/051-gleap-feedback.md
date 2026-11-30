# 051 — Gleap for reports, ideas and messages

Status: Accepted — 2026-11-30 (Téo: Gleap on the iPhone, the Mac and the
site, so people can report a bug, suggest an idea and write to us). Amends
ADR 002 and ADR 031.

## Context

Sondine has no account and no server of ours that knows its users. A
problem reached us only by mail (the diagnostic, ADR 042) or a GitHub issue.
Gleap gives a form, a chat and a list of ideas, from its own servers, with
SDKs for iOS and the web. Its SDKs, left as they are, also send console logs,
network requests, replays, device data and page views; on iOS they take a
screenshot each time the widget opens. Sondine's window can read the whole
memory through its bridge.

## Decision

- **On demand, in the apps.** Nothing of Gleap runs at launch. The iPhone
  initialises the SDK at the first tap on « Signaler un problème » or « Nous
  écrire » (Réglages), the Mac opens its window at « Aide ▸ Signaler un
  problème… », and only then.
- **The site loads it with every page**, as Gleap's guide does, in the
  common head (repository Sondine-Website, ADR 043), from
  `sdk.gleap.io/latest`.
- **Nothing automatic beyond the form.** On every platform, before Gleap
  starts: no console logs, every request left out of network logs (`["/"]`,
  matched as a substring), no environment data (device, URL, screen), no
  page views (web), no screenshot or recording asked for in a conversation,
  no logs asked for remotely, no cookies (web), no shake or screenshot
  gesture (iOS), no floating button in the apps. Gleap gets what the person
  writes, attaches or answers, their e-mail when they type it, and what any
  connection carries (IP address, user agent), with its anonymous session.
- **No page views on iOS.** The iOS SDK 19.5.1 reports the title of the
  screen on top (or its class), for a `NATIVE` application only, and has no
  switch for it: the app declares another type (`setApplicationType`), which
  with device data and capture off changes nothing else.
- **Replays.** They are a dashboard switch the SDKs follow. On the web the
  page is blocked for them (`blockSelector: "body"`), so a replay or a
  screenshot is blank. On iOS the replay helper, public in the pinned SDK,
  is stopped and emptied when the config loads and before each opening.
- **The iPhone's screenshot.** The iOS SDK draws the app's window as the
  widget opens, and joins it to a report unless the dashboard's form leaves
  it out. Gleap opens over a screen of ours with only Sondine's name, so
  that screenshot never shows a recording, a name or a transcript.
- **The Mac's window.** Gleap never runs in Sondine's window. It has a
  window of its own: no preload, `sandbox` and `contextIsolation`, its own
  partition (`persist:gleap`, so a conversation can go on), a page served by
  main from `sondine-feedback://gleap/` with a CSP that names Gleap's hosts
  only and a nonce for its scripts, permissions and downloads refused, and a
  request filter that cancels everything but that page and `*.gleap.io` /
  `*.gleap.ai` over HTTPS and WebSocket. Gleap's messenger asks for Google
  Tag Manager, Cookiebot, Cloudflare's analytics and images from other hosts:
  the filter cancels them (measured on 2026-11-30). Sondine's own session and
  CSP still refuse Gleap.
- **Pinned.** iOS: the Swift package at exactly 19.5.1 (`Package.resolved`
  holds its commit). Mac: `sdk.gleap.io/19.9.1/index.js` with its SHA-384
  (Subresource Integrity); a changed file does not run, and the window says
  Gleap cannot be reached. The site follows Gleap's `latest`, as Téo chose.
- **No identity.** No `identify`, no JWT: Sondine has no account. The form
  asks for an e-mail when the person wants an answer.
- **Region.** The project is in Gleap's EU region: its settings come from
  `api.gleap.io` (as from `api.eu.gleap.ai`) and the US API answers « Project
  not found » (2026-11-30). Gleap hosts that region in Frankfurt
  (DigitalOcean); its providers for AI, mail and monitoring may process
  data elsewhere, under its DPA. Texts say that much, no more.
- The project's identifier (`1lnajivp0AIKrtEpxzL2b5uyUe5qX3VP`) is a client
  key and is committed.

## Consequences

- The iPhone app has a third-party dependency (ADR 031 said none to start),
  and its privacy label in App Store Connect must declare customer support
  data (Téo's to update).
- The iOS SDK is under Gleap's own license (used as is, no modification):
  NOTICE lists it under the additional permission of AGPL section 7, as for
  Nucleo and Allo. The Mac and the site fetch Gleap's script, they do not
  ship it.
- `docs/network.md` and the site's privacy policy list Gleap; a change to
  these settings changes them in the same commit.
- Gleap's dashboard decides the forms' contents and may ask more fields: the
  person still sees and fills them. Keep the forms' « Exclude data » switches
  on for screenshot, replays, logs and environment data.
