// sondine.app/cloud (Téo, 2026-11-19): the page the desktop's first run opens
// on a Mac too small for the local model. It asks for an e-mail, to tell
// the user when the cloud transcription is ready, and passes it to the team's
// Discord channel through a webhook kept as a secret of the Worker. The page
// says what the e-mail is for and where it goes; the Worker keeps nothing and
// logs nothing. Deploy it with the site's privacy policy it links to.
// French or English, from the browser's languages.
//
// Its look is sondine.app's (2026-12-01, the home page's v13): Graphical's
// colors, Allo, the sky panel, the pill buttons, the soft cards. Allo is the
// app's file, served by this Worker at FONT_PATH (index.ts); the sky's photo is
// the site's own, with a gradient under it should it be missing.

export interface Env {
  /** The Discord webhook (a secret: `wrangler secret put DISCORD_WEBHOOK`). */
  readonly DISCORD_WEBHOOK: string;
}

type Lang = "fr" | "en";

const TEXT = {
  fr: {
    eyebrow: "Cloud Sondine",
    title: "Soyez prévenu quand le cloud ouvre",
    sky: "cloud",
    lead: "Le Cloud Sondine ouvre par petites vagues pour les Mac qui n’ont pas assez de mémoire pour le modèle local (60 min d’essai gratuit sans carte, puis tarif Fondateur 19 € TTC/mois pour 40 h/mois). L’essai se prend en un clic dans l’app ; quand une vague est complète, laissez votre e-mail pour être prévenu de la suivante.",
    noticeTitle: "Transparence bêta (Vague 1)",
    notice:
      "La Vague 1 tourne sur un serveur ordinaire de Synapsr, qui fait aussi tourner d’autres services (file partagée, sans garantie de disponibilité). Des agents logiciels de Synapsr y ont un accès administrateur. L’audio des conversations terminées y part chiffré jusqu’au programme, reste en mémoire le temps du calcul puis est effacé, mais ce n’est pas une ZDR (zéro rétention garantie) : les administrateurs de ce serveur, ces agents compris, pourraient techniquement y accéder pendant la transcription. Nous nous engageons sur l’honneur à ne rien lire ni écouter, et vos données n’entraînent aucun modèle.",
    email: "Votre e-mail",
    placeholder: "vous@exemple.fr",
    send: "Me prévenir",
    use: "Votre e-mail arrive dans un salon Discord privé de notre équipe et sert seulement à vous prévenir. Il y reste jusqu’à ce que nous l’effacions ; demandez-le quand vous voulez.",
    invalid: "Cette adresse ne semble pas valide.",
    failed: "L’envoi n’a pas abouti. Réessayez dans un moment.",
    policy: "Politique de confidentialité",
    terms: "Conditions",
    thanks: "C’est noté",
    thanksLead: "Nous vous écrirons dès qu’une place s’ouvre dans la prochaine vague.",
    back: "Retour à sondine.app",
    home: "Sondine, accueil",
    language: "Langue",
    links: "Liens",
  },
  en: {
    eyebrow: "Sondine Cloud",
    title: "Be told when the cloud opens",
    sky: "cloud",
    lead: "Sondine Cloud opens in small waves for Macs without enough memory for the local model (60-minute free trial with no card, then €19/month incl. VAT Founder rate for 40 h/month). The trial takes one click in the app; when a wave is full, leave your e-mail to be told of the next one.",
    noticeTitle: "Wave 1 beta transparency",
    notice:
      "Wave 1 runs on an ordinary Synapsr server that also runs other services (shared queue, no availability guarantee). Software agents of Synapsr have administrator access to it. Audio of finished conversations goes encrypted up to the program, stays in memory only while transcribing, and is then erased, but it is not zero data retention (ZDR): the server’s administrators, these agents included, could technically access it during transcription. We give our word never to read or listen to it, and your data trains no model.",
    email: "Your e-mail",
    placeholder: "you@example.com",
    send: "Tell me",
    use: "Your e-mail reaches a private Discord channel of our team and is only used to tell you. It stays there until we delete it; ask whenever you want.",
    invalid: "This address does not look valid.",
    failed: "It did not go through. Try again in a moment.",
    policy: "Privacy policy",
    terms: "Terms",
    thanks: "Noted",
    thanksLead: "We will write as soon as a spot opens in the next wave.",
    back: "Back to sondine.app",
    home: "Sondine, home",
    language: "Language",
    links: "Links",
  },
} as const satisfies Record<Lang, Record<string, string>>;

const MAX_EMAIL = 254;
const EMAIL = /^[^\s@`<>"']+@[^\s@`<>"']+\.[^\s@`<>"']+$/u;

/** Allo, the app's file (packages/ui/src/fonts), renamed should it change. */
export const FONT_PATH = "/cloud/allo-round0.woff2";

export function langOf(request: Request): Lang {
  const asked = new URL(request.url).searchParams.get("lang");
  if (asked === "fr" || asked === "en") return asked;
  return (request.headers.get("accept-language") ?? "").toLowerCase().startsWith("fr")
    ? "fr"
    : "en";
}

export function validEmail(value: string): boolean {
  return value.length <= MAX_EMAIL && EMAIL.test(value);
}

export async function handle(
  request: Request,
  env: Env,
  send: typeof fetch = fetch,
  font: ArrayBuffer | null = null,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === FONT_PATH && font !== null) return fontResponse(request, font);
  if (pathname !== "/cloud") return new Response(null, { status: 404 });
  const lang = langOf(request);
  if (request.method === "GET" || request.method === "HEAD") {
    return page(lang, { kind: "form" });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const form = await request.formData().catch(() => null);
  const email = String(form?.get("email") ?? "").trim();
  // A field people never see: what fills it is a robot.
  if (String(form?.get("website") ?? "") !== "") return page(lang, { kind: "thanks" });
  if (!validEmail(email)) return page(lang, { kind: "form", error: "invalid", email }, 400);
  const sent = await send(env.DISCORD_WEBHOOK, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: `Inscription au cloud : \`${email}\` (${lang})`,
      allowed_mentions: { parse: [] },
    }),
  }).catch(() => null);
  if (sent === null || !sent.ok) return page(lang, { kind: "form", error: "failed", email }, 502);
  return page(lang, { kind: "thanks" });
}

function fontResponse(request: Request, font: ArrayBuffer): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405 });
  }
  return new Response(request.method === "HEAD" ? null : font, {
    headers: {
      "content-type": "font/woff2",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

type View =
  | { readonly kind: "form"; readonly error?: "invalid" | "failed"; readonly email?: string }
  | { readonly kind: "thanks" };

const escape = (value: string) => value.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);

/** The title, its sky word drawn in the dawn's gradient, as the home page's hero. */
const skyTitle = (title: string, word: string) =>
  title.replace(word, `<span class="sky-word">${word}</span>`);

function form(
  t: (typeof TEXT)[Lang],
  lang: Lang,
  error: "invalid" | "failed" | undefined,
  email: string,
) {
  const prefix = lang === "fr" ? "/fr" : "";
  const invalid = error === "invalid";
  const said =
    error === undefined
      ? `<p class="alert hint" id="email-hint">${ALERT}<span>${t.invalid}</span></p>`
      : `<p class="alert" id="email-error" role="alert">${ALERT}<span>${t[error]}</span></p>`;
  return `<section class="sky rise" style="--d:60ms">
  <p class="eyebrow"><span class="dot" aria-hidden="true"></span>${t.eyebrow}</p>
  <h1>${skyTitle(t.title, t.sky)}</h1>
  <p class="lead">${t.lead}</p>
</section>
<aside class="notice rise" style="--d:140ms" aria-labelledby="notice-title">
  <h2 id="notice-title">${t.noticeTitle}</h2>
  <p>${t.notice}</p>
</aside>
<section class="card rise" style="--d:220ms">
  <form method="post" action="/cloud?lang=${lang}"${invalid ? " data-invalid" : ""}>
    <label for="email">${t.email}</label>
    <div class="field">
      <input id="email" name="email" type="email" required autocomplete="email" inputmode="email" maxlength="${MAX_EMAIL}" placeholder="${t.placeholder}" value="${escape(email)}"${error === undefined ? "" : ` aria-invalid="${invalid}" aria-describedby="email-error"`}>
      <button type="submit">${t.send}</button>
    </div>
    <input class="trap" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
    ${said}
  </form>
  <p class="use">${t.use} <a href="${prefix}/privacy-policy">${t.policy}</a></p>
</section>`;
}

function thanks(t: (typeof TEXT)[Lang], lang: Lang) {
  return `<section class="sky rise" style="--d:60ms">
  <span class="done" aria-hidden="true">${CHECK}</span>
  <h1>${t.thanks}</h1>
  <p class="lead">${t.thanksLead}</p>
</section>
<p class="rise" style="--d:160ms"><a class="pill secondary" href="${HOME[lang]}">${t.back}</a></p>`;
}

const HOME: Record<Lang, string> = { fr: "https://sondine.app/fr/", en: "https://sondine.app/" };

function page(lang: Lang, view: View, status = 200): Response {
  const t = TEXT[lang];
  const prefix = lang === "fr" ? "/fr" : "";
  const body =
    view.kind === "thanks" ? thanks(t, lang) : form(t, lang, view.error, view.email ?? "");
  const language = (code: Lang) =>
    `<a href="/cloud?lang=${code}" hreflang="${code}" lang="${code}"${code === lang ? ' aria-current="page"' : ""}>${code.toUpperCase()}</a>`;
  const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0c0c0d" media="(prefers-color-scheme: dark)">
<title>Sondine · ${view.kind === "thanks" ? t.thanks : t.title}</title>
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="preload" href="${FONT_PATH}" as="font" type="font/woff2" crossorigin>
<style>${STYLE}</style>
</head>
<body>
<header class="column bar">
  <a class="mark" href="${HOME[lang]}" aria-label="${t.home}">${wordmark()}</a>
  <nav class="langs" aria-label="${t.language}">${language("fr")}${language("en")}</nav>
</header>
<main class="column">${body}</main>
<footer class="column"><div class="foot">
  ${wordmark()}
  <nav aria-label="${t.links}">
    <a href="${HOME[lang]}">sondine.app</a>
    <a href="${prefix}/privacy-policy">${t.policy}</a>
    <a href="${prefix}/terms">${t.terms}</a>
  </nav>
</div></footer>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

/*
 * The site's theme (sondine-site, graphical/generated/theme.css and
 * src/styles): white canvas and near-white cards in light, #0c0c0d in dark;
 * black pills that turn white in dark; the sky's teal, pale blue and ember;
 * corners of 28 and 35 px; the sky's deep shadow. No script: the mode is the
 * system's.
 */
const STYLE = `
@font-face { font-family: "Allo"; src: url("${FONT_PATH}") format("woff2"); font-weight: 100 900; font-style: normal; font-display: swap; }
:root {
  color-scheme: light dark;
  --canvas: #ffffff; --surface: #fbfbfb; --surface-muted: #f4f4f4; --line: #e7e7e7; --line-soft: #e7e7e733;
  --text: #000000; --text-soft: #555555; --muted: #7d7d7d;
  --accent: #000000; --accent-text: #ffffff; --accent-hover: #00000099;
  --danger: #fc032d; --focus: #000000; --shadow-m: 0 8px 24px #00000013;
  --teal: #2596be; --pale: #b8e2f2; --ember: #e98a3a;
  --sky-ink: #ffffff; --sky-ink-muted: #ffffffd9; --sky-ink-soft: #ffffffb3;
  --sky-glass: #ffffff26; --sky-glass-strong: #ffffff40; --sky-deep: #0b2230;
  --sky-shadow: 0 40px 90px -40px rgb(8 28 44 / 0.55), 0 18px 36px -24px rgb(8 28 44 / 0.35);
  --ease: cubic-bezier(0.16, 1, 0.3, 1); --ease-large: cubic-bezier(0.22, 1, 0.36, 1);
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #0c0c0d; --surface: #161618; --surface-muted: #222224; --line: #3d3d3d; --line-soft: #3d3d3d33;
    --text: #ffffff; --text-soft: #cfcfcf; --muted: #ababab;
    --accent: #ffffff; --accent-text: #0c0c0d; --accent-hover: #ffffff66;
    --focus: #ffffff; --shadow-m: 0 8px 24px #00000040;
    --sky-shadow: 0 40px 100px -30px rgb(0 0 0 / 0.9), 0 0 90px -20px rgb(233 138 58 / 0.18);
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--canvas); -webkit-text-size-adjust: 100%; }
body {
  margin: 0; min-height: 100dvh; display: flex; flex-direction: column;
  background: var(--canvas); color: var(--text);
  font-family: "Allo", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-optical-sizing: auto; font-size: 16px; line-height: 24px;
  -webkit-font-smoothing: antialiased; text-wrap: pretty;
}
h1, h2, p { margin: 0; }
a { color: inherit; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.column { width: 100%; max-width: 42rem; margin-inline: auto; padding-inline: 16px; }
@media (min-width: 40rem) { .column { padding-inline: 25px; } }

.bar { display: flex; align-items: center; justify-content: space-between; gap: 17px; padding-block: 17px; }
.mark { display: inline-flex; border-radius: 8px; }
.mark svg { height: 24px; width: auto; display: block; }
.langs { display: flex; gap: 2px; padding: 3px; border-radius: 9999px; background: var(--surface-muted); }
.langs a {
  display: grid; place-items: center; min-width: 40px; height: 30px; padding-inline: 10px;
  border-radius: 9999px; font-size: 13px; line-height: 16px; font-weight: 500; letter-spacing: 0.02em;
  color: var(--muted); text-decoration: none; transition: color 200ms var(--ease), background-color 200ms var(--ease);
}
.langs a:hover { color: var(--text); }
.langs a[aria-current] { background: var(--canvas); color: var(--text); box-shadow: 0 1px 3px #00000014, 0 0 0 1px var(--line-soft); }

main { flex: 1; display: flex; flex-direction: column; gap: 17px; padding-top: 8px; padding-bottom: 51px; }

.sky {
  position: relative; isolation: isolate; overflow: hidden;
  display: flex; flex-direction: column; align-items: flex-start; gap: 17px;
  padding: 34px 25px 38px; border-radius: 28px; color: var(--sky-ink); box-shadow: var(--sky-shadow);
  background: radial-gradient(ellipse 80% 70% at 85% 110%, color-mix(in oklab, var(--ember) 55%, transparent), transparent 70%),
    linear-gradient(165deg, color-mix(in oklab, var(--teal) 70%, var(--pale)) 0%, var(--teal) 45%, var(--sky-deep) 100%);
}
.sky::before {
  content: ""; position: absolute; inset: 0; z-index: -2;
  background-image: url("/sky-tall-1350.webp");
  background-image: image-set(url("/sky-tall-1350.avif") type("image/avif"), url("/sky-tall-1350.webp") type("image/webp"));
  background-size: cover; background-position: center 78%;
}
.sky::after {
  content: ""; position: absolute; inset: 0; z-index: -1;
  background: radial-gradient(ellipse 70% 60% at 18% 32%, #2596be66, transparent 70%),
    linear-gradient(to top, color-mix(in oklab, var(--sky-deep) 35%, transparent), transparent 55%);
}
@media (min-width: 40rem) { .sky { padding: 51px 42px 51px; border-radius: 35px; gap: 25px; } }
.eyebrow {
  display: inline-flex; align-items: center; gap: 8px; height: 28px; padding-inline: 12px;
  border-radius: 9999px; background: var(--sky-glass); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  font-size: 13px; line-height: 16px; font-weight: 500; letter-spacing: 0.01em;
}
.eyebrow .dot { width: 6px; height: 6px; border-radius: 9999px; background: var(--ember); box-shadow: 0 0 0 3px #e98a3a40; }
h1 {
  max-width: 18ch; font-weight: 560; font-size: 36px; line-height: 37px; letter-spacing: -0.035em; text-wrap: balance;
}
@media (min-width: 40rem) { h1 { font-size: 44px; line-height: 44px; } }
.sky-word { color: #fbd9bd; }
@supports ((background-clip: text) or (-webkit-background-clip: text)) {
  .sky-word {
    background-image: linear-gradient(100deg, var(--ember) 0%, color-mix(in oklab, var(--ember) 45%, white) 40%, color-mix(in oklab, var(--ember) 8%, white) 100%);
    -webkit-background-clip: text; background-clip: text; color: transparent; padding-inline-end: 0.04em;
  }
}
.lead { max-width: 36rem; color: var(--sky-ink-muted); font-size: 16px; line-height: 24px; }
@media (min-width: 40rem) { .lead { font-size: 19px; line-height: 25px; letter-spacing: -0.015em; } }
.done {
  display: grid; place-items: center; width: 48px; height: 48px; border-radius: 9999px;
  background: var(--sky-glass-strong); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
}
.done svg { width: 22px; height: 22px; }
.done path { stroke-dasharray: 24; stroke-dashoffset: 24; animation: draw 520ms 380ms var(--ease-large) forwards; }

.notice { display: flex; flex-direction: column; gap: 4px; padding: 17px 25px 20px; border-radius: 28px; background: var(--surface-muted); }
.notice h2 { font-size: 14px; line-height: 20px; font-weight: 600; letter-spacing: 0.01em; }
.notice p { font-size: 14px; line-height: 20px; letter-spacing: 0.01em; color: var(--text-soft); }

.card { display: flex; flex-direction: column; gap: 17px; padding: 25px; border-radius: 28px; background: var(--surface); box-shadow: 0 0 0 1px var(--line-soft); }
@media (prefers-color-scheme: light) { .card { box-shadow: 0 0 0 1px var(--line); } }
form { display: flex; flex-direction: column; gap: 8px; }
label { font-size: 14px; line-height: 20px; font-weight: 500; letter-spacing: 0.01em; }
.field { display: flex; flex-direction: column; gap: 8px; }
input {
  font: inherit; color: inherit; width: 100%; min-width: 0; height: 48px; padding-inline: 20px;
  border: 0; border-radius: 9999px; background: var(--canvas); box-shadow: 0 0 0 1px var(--line);
  transition: box-shadow 200ms var(--ease);
}
input::placeholder { color: var(--muted); opacity: 1; }
input:focus { outline: none; box-shadow: 0 0 0 2px var(--focus); }
button, .pill {
  position: relative; isolation: isolate; overflow: hidden;
  display: inline-flex; align-items: center; justify-content: center; gap: 8px; flex-shrink: 0;
  height: 48px; padding-inline: 25px; border: 0; border-radius: 9999px;
  font: inherit; font-weight: 500; white-space: nowrap; text-decoration: none; cursor: pointer;
  background: var(--accent); color: var(--accent-text);
  transition: background-color 200ms var(--ease), scale 200ms var(--ease);
}
button:active, .pill:active { scale: 0.98; }
button::before {
  content: ""; position: absolute; inset: -60%; z-index: -1;
  background: conic-gradient(from 0deg, var(--pale), var(--ember), var(--teal), var(--pale));
  filter: blur(12px); opacity: 0; transition: opacity 360ms var(--ease-large);
}
@media (hover: hover) {
  button:hover::before { opacity: 0.45; animation: turn 5s linear infinite; }
  .pill.secondary:hover { background: var(--line); }
}
.pill.secondary { background: var(--surface-muted); color: var(--text); }
@media (min-width: 30rem) {
  .field { flex-direction: row; align-items: center; padding: 5px; border-radius: 9999px; background: var(--canvas); box-shadow: 0 0 0 1px var(--line), var(--shadow-m); transition: box-shadow 200ms var(--ease); }
  .field input { flex: 1; height: 44px; padding-inline: 16px; background: transparent; box-shadow: none; }
  .field input:focus { box-shadow: none; }
  .field:has(input:focus) { box-shadow: 0 0 0 2px var(--focus), var(--shadow-m); }
  .field button { height: 44px; }
}
form[data-invalid] .field, form[data-invalid] input, .field:has(input:user-invalid), input:user-invalid { box-shadow: 0 0 0 2px var(--danger); }
@media (min-width: 30rem) {
  form[data-invalid] .field, .field:has(input:user-invalid) { box-shadow: 0 0 0 2px var(--danger), var(--shadow-m); }
  form[data-invalid] input, input:user-invalid { box-shadow: none; }
}
.alert {
  display: flex; align-items: flex-start; gap: 8px; padding: 10px 14px; border-radius: 12px;
  background: color-mix(in oklab, var(--danger) 8%, transparent); font-size: 14px; line-height: 20px; letter-spacing: 0.01em;
  animation: shake 360ms var(--ease-large);
}
.alert svg { flex-shrink: 0; width: 16px; height: 16px; margin-top: 2px; color: var(--danger); }
.hint { display: none; animation: none; }
form:has(input:user-invalid) .hint { display: flex; }
.use { font-size: 13px; line-height: 18px; color: var(--muted); }
.use a { color: var(--text); font-weight: 500; text-underline-offset: 3px; }
.trap { position: absolute; left: -9999px; width: 1px; height: 1px; }

.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 13px 25px; padding-block: 25px 34px; border-top: 1px solid var(--line); color: var(--muted); }
.foot svg { height: 18px; width: auto; display: block; color: var(--text); }
.foot nav { display: flex; flex-wrap: wrap; gap: 8px 25px; font-size: 14px; line-height: 20px; letter-spacing: 0.01em; }
.foot a { text-decoration: none; border-radius: 8px; transition: color 200ms var(--ease); }
.foot a:hover { color: var(--text); }

.rise { animation: rise 640ms var(--d, 0ms) var(--ease-large) both; }
@keyframes rise { from { opacity: 0; translate: 0 14px; } }
@keyframes turn { to { rotate: 360deg; } }
@keyframes draw { to { stroke-dashoffset: 0; } }
@keyframes shake { 0%, 100% { translate: 0; } 25% { translate: -3px; } 75% { translate: 3px; } }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .done path { stroke-dashoffset: 0; }
}
`;

const ALERT = `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 4.5v4.2" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><circle cx="8" cy="11.3" r="1" fill="#fff"/></svg>`;

const CHECK = `<svg viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** Sondine's wordmark, the site's drawing (sondine-site, src/components/logo.tsx), in the text's color. */
const wordmark = () =>
  `<svg viewBox="0 0 455 99" fill="currentColor" aria-hidden="true"><path d="${MARK}"/><path d="${LETTERS}"/></svg>`;

const MARK = [
  "M88.0711 91.7175C86.024 90.4656 91.8947 81.176 92.9377 79.5186C97.4533 72.3439 102.534 65.4696 107.812 58.8305C112.641 52.6885 117.757 46.7777 123.139 41.1206C126.068 38.0852 129.319 34.8481 132.745 32.416C133.602 31.8072 134.759 31.108 135.791 31.2966C139.009 33.5057 122.273 55.9914 120.195 58.7319C115.169 65.3988 109.846 71.8377 104.246 78.0269C101.651 80.8816 91.2979 92.1838 88.0711 91.7175Z",
  "M97.553 96.0444C95.8844 94.6426 101.51 85.9559 102.508 84.3897C105.728 79.3989 109.161 74.5444 112.796 69.8411C118.165 62.7628 123.892 55.9632 129.952 49.4718C132.832 46.424 136.157 43.0566 139.551 40.6201C140.245 40.1223 141.307 39.4862 142.151 39.6383C142.568 39.9973 142.603 40.5457 142.449 41.0826C141.51 44.3603 139.448 47.7122 137.635 50.6029C134.367 55.7241 130.872 60.7013 127.162 65.5177C122.289 71.9436 117.13 78.149 111.705 84.1125C108.351 87.7748 104.554 91.7461 100.607 94.7378C99.7993 95.3503 98.5588 96.1915 97.553 96.0444Z",
  "M81.6238 83.3557C80.0417 82.092 84.9762 74.2895 85.9126 72.782C89.5369 67.066 93.4441 61.5286 97.6186 56.1938C102.286 50.0963 107.218 44.2055 112.399 38.5402C115.655 35.0071 119.288 31.2297 123.095 28.3159C123.908 27.6933 125.203 26.8034 126.22 26.9447C126.658 27.3133 126.689 27.8676 126.527 28.4259C125.589 31.6639 123.529 35.0187 121.752 37.8591C118.678 42.6863 115.398 47.3835 111.923 51.9362C106.702 58.873 101.153 65.5568 95.2952 71.9615C92.0319 75.5006 88.2952 79.3773 84.4364 82.2351C83.6779 82.7968 82.5601 83.5057 81.6238 83.3557Z",
  "M107.326 98.1626C106.369 96.8755 110.044 91.1872 110.871 89.8727C113.62 85.5739 116.55 81.39 119.652 77.3337C123.399 72.3576 127.313 67.5082 131.385 62.7952C133.574 60.2715 143.707 48.5765 146.48 48.7635C147.482 49.8532 143.918 55.4529 143.208 56.5936C140.31 61.1623 137.207 65.6019 133.912 69.8971C131.313 73.3448 128.63 76.7281 125.865 80.0437C123.211 83.2345 110.655 98.1944 107.326 98.1626Z",
  "M77.4057 74.2592C76.9862 73.9535 77.0474 73.5012 77.2 73.0129C77.9042 70.7622 79.4153 68.2545 80.6553 66.2819C85.3638 58.7893 91.0524 51.4003 96.6201 44.5411C99.2306 41.3251 112.95 24.8623 116.386 24.8265C117.595 25.6144 114.202 31.0168 113.615 31.9904C110.041 37.9249 105.265 44.1984 101.075 49.6353C97.9554 53.684 81.3551 74.1553 77.4057 74.2592Z",
  "M118.444 96.8886C118.363 96.8174 118.324 96.746 118.318 96.6312C118.193 94.3601 128.473 81.003 130.357 78.5984C132.766 75.5251 145.539 59.595 148.299 59.1625C148.386 59.2386 148.432 59.3037 148.447 59.4253C148.691 61.3711 138.967 74.1762 137.256 76.3655C134.695 79.6421 121.34 96.4299 118.444 96.8886Z",
  "M76.0654 63.1252C75.9895 63.0611 75.9469 62.9948 75.9286 62.8918C75.5554 60.7948 86.9692 46.0716 88.9867 43.5141C91.197 40.7131 103.241 25.7939 105.92 25.3837C105.976 25.4381 106.042 25.5282 106.041 25.5996C106.013 26.8493 103.809 30.1347 103.193 31.0904C101.186 34.2018 98.1591 38.2268 96.0631 41.0226C93.4204 44.5479 79.29 62.3081 76.0654 63.1252Z",
  "M78.6022 49.9293C78.5744 49.8893 78.5434 49.851 78.5311 49.803C78.4523 49.4962 78.7554 48.904 78.8945 48.6305C79.6287 47.1821 80.9424 45.3581 81.832 44.0716C83.6023 41.5114 91.3098 31.6714 93.6341 30.8121L93.7184 30.9505C93.7508 31.3179 93.5416 31.7249 93.3744 32.0545C92.6118 33.5594 91.235 35.4843 90.3043 36.8138C88.4805 39.4197 80.9293 49.0526 78.6022 49.9293Z",
  "M130.673 91.4617C130.137 89.4855 143.448 72.9247 145.795 72.3595C146.58 73.9954 133.201 90.7198 130.673 91.4617Z",
].join(" ");

const LETTERS = [
  "M38.912 98.432C32.9387 98.432 27.3067 97.3653 22.016 95.232C16.8107 93.0133 12.288 89.8987 8.448 85.888C4.69333 81.8773 1.87733 77.1413 0 71.68L16.256 64.384C18.6453 69.5893 21.9307 73.6853 26.112 76.672C30.3787 79.6587 35.072 81.152 40.192 81.152C42.9227 81.152 45.2693 80.7253 47.232 79.872C49.1947 79.0187 50.7307 77.8667 51.84 76.416C52.9493 74.88 53.504 73.088 53.504 71.04C53.504 68.8213 52.8213 66.944 51.456 65.408C50.0907 63.7867 47.9573 62.5067 45.056 61.568L26.368 55.424C18.7733 52.9493 13.056 49.4507 9.216 44.928C5.376 40.32 3.456 34.816 3.456 28.416C3.456 22.784 4.82133 17.8347 7.552 13.568C10.368 9.30133 14.2507 5.97333 19.2 3.584C24.2347 1.19467 29.9947 0 36.48 0C42.1973 0 47.488 0.981333 52.352 2.944C57.216 4.90667 61.3973 7.68 64.896 11.264C68.48 14.848 71.168 19.1573 72.96 24.192L56.832 31.488C55.04 27.0507 52.352 23.5947 48.768 21.12C45.184 18.56 41.088 17.28 36.48 17.28C33.8347 17.28 31.488 17.7067 29.44 18.56C27.392 19.4133 25.8133 20.6507 24.704 22.272C23.5947 23.808 23.04 25.6 23.04 27.648C23.04 29.8667 23.7653 31.8293 25.216 33.536C26.6667 35.1573 28.8427 36.4373 31.744 37.376L50.048 43.264C57.728 45.7387 63.4453 49.1947 67.2 53.632C71.04 58.0693 72.96 63.488 72.96 69.888C72.96 75.4347 71.5093 80.384 68.608 84.736C65.7067 89.0027 61.696 92.3733 56.576 94.848C51.5413 97.2373 45.6533 98.432 38.912 98.432Z",
  "M151.146 96.896V27.008H169.066V40.832L168.042 37.76C169.663 33.5787 172.266 30.5067 175.85 28.544C179.519 26.496 183.786 25.472 188.65 25.472C193.941 25.472 198.549 26.5813 202.474 28.8C206.485 31.0187 209.599 34.1333 211.818 38.144C214.037 42.0693 215.146 46.6773 215.146 51.968V96.896H195.946V56.064C195.946 53.3333 195.391 50.9867 194.282 49.024C193.258 47.0613 191.765 45.5253 189.802 44.416C187.925 43.3067 185.706 42.752 183.146 42.752C180.671 42.752 178.453 43.3067 176.49 44.416C174.527 45.5253 172.991 47.0613 171.882 49.024C170.858 50.9867 170.346 53.3333 170.346 56.064V96.896H151.146Z",
  "M251.707 98.432C244.88 98.432 238.779 96.8107 233.403 93.568C228.027 90.3253 223.76 85.9307 220.603 80.384C217.531 74.8373 215.995 68.6933 215.995 61.952C215.995 55.1253 217.574 48.9813 220.731 43.52C223.888 37.9733 228.155 33.5787 233.531 30.336C238.907 27.0933 244.923 25.472 251.579 25.472C256.699 25.472 261.222 26.4533 265.147 28.416C269.158 30.2933 272.315 32.9813 274.619 36.48L271.675 40.32V0H290.875V96.896H272.955V84.096L274.747 88.064C272.358 91.4773 269.115 94.08 265.019 95.872C260.923 97.5787 256.486 98.432 251.707 98.432ZM254.011 81.152C257.51 81.152 260.582 80.3413 263.227 78.72C265.872 77.0987 267.92 74.8373 269.371 71.936C270.907 69.0347 271.675 65.7067 271.675 61.952C271.675 58.1973 270.907 54.8693 269.371 51.968C267.92 49.0667 265.872 46.8053 263.227 45.184C260.582 43.5627 257.51 42.752 254.011 42.752C250.512 42.752 247.355 43.6053 244.539 45.312C241.808 46.9333 239.675 49.1947 238.139 52.096C236.603 54.912 235.835 58.1973 235.835 61.952C235.835 65.7067 236.603 69.0347 238.139 71.936C239.675 74.8373 241.808 77.0987 244.539 78.72C247.355 80.3413 250.512 81.152 254.011 81.152Z",
  "M295.976 96.896V27.008H315.176V96.896H295.976ZM295.976 20.736V1.536H315.176V20.736H295.976Z",
  "M320.266 96.896V27.008H338.186V40.832L337.162 37.76C338.783 33.5787 341.386 30.5067 344.97 28.544C348.639 26.496 352.906 25.472 357.77 25.472C363.061 25.472 367.669 26.5813 371.594 28.8C375.605 31.0187 378.719 34.1333 380.938 38.144C383.157 42.0693 384.266 46.6773 384.266 51.968V96.896H365.066V56.064C365.066 53.3333 364.511 50.9867 363.402 49.024C362.378 47.0613 360.885 45.5253 358.922 44.416C357.045 43.3067 354.826 42.752 352.266 42.752C349.791 42.752 347.573 43.3067 345.61 44.416C343.647 45.5253 342.111 47.0613 341.002 49.024C339.978 50.9867 339.466 53.3333 339.466 56.064V96.896H320.266Z",
  "M421.595 98.432C414.171 98.432 407.728 96.8107 402.267 93.568C396.806 90.24 392.582 85.8027 389.595 80.256C386.608 74.7093 385.115 68.5653 385.115 61.824C385.115 54.8267 386.651 48.5973 389.723 43.136C392.88 37.6747 397.104 33.3653 402.395 30.208C407.686 27.0507 413.659 25.472 420.315 25.472C425.862 25.472 430.768 26.368 435.035 28.16C439.302 29.8667 442.886 32.2987 445.787 35.456C448.774 38.6133 451.035 42.2827 452.571 46.464C454.107 50.56 454.875 55.04 454.875 59.904C454.875 61.2693 454.79 62.6347 454.619 64C454.534 65.28 454.32 66.3893 453.979 67.328H401.627V53.248H443.099L434.011 59.904C434.864 56.2347 434.822 52.992 433.883 50.176C432.944 47.2747 431.28 45.0133 428.891 43.392C426.587 41.6853 423.728 40.832 420.315 40.832C416.987 40.832 414.128 41.6427 411.739 43.264C409.35 44.8853 407.558 47.2747 406.363 50.432C405.168 53.5893 404.699 57.4293 404.955 61.952C404.614 65.8773 405.083 69.3333 406.363 72.32C407.643 75.3067 409.606 77.6533 412.251 79.36C414.896 80.9813 418.096 81.792 421.851 81.792C425.264 81.792 428.166 81.1093 430.555 79.744C433.03 78.3787 434.95 76.5013 436.315 74.112L451.675 81.408C450.31 84.8213 448.134 87.808 445.147 90.368C442.246 92.928 438.79 94.9333 434.779 96.384C430.768 97.7493 426.374 98.432 421.595 98.432Z",
].join(" ");
