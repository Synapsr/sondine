import type { SettingsPage } from "../../routes/search-params";
import { m } from "../../paraglide/messages.js";
import { SHORTCUT_ACTIONS, SHORTCUT_IDS, type ShortcutId } from "../../shortcuts/registry";

// What Settings' search finds (Téo, 2026-12-02): every setting by its name,
// its muted line, its help, and the words people use for it in French and in
// English (« micro » finds Écoute, « IA » the agents), whatever the app's
// language. Only these words are searched: nothing of the user's.

export interface SettingEntry {
  /** The row's anchor on its page (`data-setting`). */
  readonly id: string;
  readonly page: SettingsPage;
  /** Its name, as its row shows it. */
  readonly label: () => string;
  /** Its muted line or its help, searched after the name. */
  readonly detail?: () => string;
  /** Other words for it, in both languages, lowercase. */
  readonly words: readonly string[];
  /** Settings it leads to, by id: a quiet link under its row, lit on arrival. */
  readonly related?: readonly string[];
  /**
   * The setting it needs, when its row shows only once that one is on: the
   * search leads there, with `line` saying so. Nothing is turned on.
   */
  readonly requires?: { readonly id: string; readonly line: () => string };
}

/** A page's own words, besides its title (shared with ⌘K). */
export const PAGE_WORDS: Record<SettingsPage, readonly string[]> = {
  general: ["général", "general", "préférences", "preferences"],
  shortcuts: ["raccourcis", "shortcuts", "clavier", "keyboard", "touches", "keys"],
  transcription: ["transcription", "transcrire", "transcribe", "modèle", "model"],
  vocabulary: ["vocabulaire", "vocabulary", "mots", "words"],
  dictation: ["dictée", "dictation", "dicter", "dictate", "speech to text"],
  journal: ["journal", "résumé", "summary", "engagements", "commitments"],
  listening: ["écoute", "listening", "micro", "microphone", "mic", "enregistrer", "record"],
  privacy: ["confidentialité", "privacy", "vie privée", "rgpd", "gdpr"],
  subscription: ["abonnement", "subscription", "cloud", "facturation", "billing"],
  retention: ["conservation", "retention", "durée", "duration", "confidentialité", "privacy"],
  voices: ["voix", "voices", "personnes", "people"],
  phone: ["iphone", "téléphone", "phone", "mobile"],
  ai: [
    "ia",
    "ai",
    "intelligence artificielle",
    "claude",
    "abonnement ia",
    "llm",
    "modèle",
    "model",
  ],
  agents: ["agents", "apps", "mcp"],
  statistics: ["statistiques", "statistics", "stats"],
  data: ["données", "data", "sauvegarde", "backup"],
  advanced: ["avancé", "advanced", "état", "status", "diagnostic"],
};

const LISTED: readonly SettingEntry[] = [
  {
    id: "language",
    page: "general",
    label: m.language_label,
    // As the Mac's, unless the user chose one (ADR 058).
    words: [
      "langue",
      "language",
      "français",
      "french",
      "anglais",
      "english",
      "langue du mac",
      "système",
      "system",
    ],
  },
  {
    id: "theme",
    page: "general",
    label: m.theme_label,
    words: ["thème", "theme", "sombre", "dark", "clair", "light", "mode nuit", "couleur", "color"],
  },
  {
    id: "traces",
    page: "general",
    label: m.settings_show_traces,
    detail: m.settings_show_traces_hint,
    words: [
      "traces",
      "trace",
      "afficher",
      "show",
      "masquer",
      "hide",
      "sons courts",
      "short sounds",
      "bruits",
      "noises",
    ],
  },
  {
    id: "login-item",
    page: "general",
    label: m.settings_login_item,
    detail: m.settings_login_item_hint,
    words: ["démarrage", "startup", "login", "connexion", "lancer", "launch", "session"],
  },
  {
    id: "updates",
    page: "general",
    label: m.settings_updates_title,
    words: ["mise à jour", "update", "version", "nouvelle version", "upgrade", "automatique"],
  },
  {
    id: "welcome",
    page: "general",
    label: m.settings_welcome_again,
    detail: m.settings_welcome_again_hint,
    words: ["accueil", "bienvenue", "welcome", "onboarding", "premier lancement", "tutoriel"],
  },
  {
    id: "hints",
    page: "general",
    label: m.settings_hints_again,
    words: ["aide", "help", "astuces", "tips", "conseils", "hints"],
  },
  {
    id: "where",
    page: "transcription",
    label: m.compute_title,
    words: [
      "transcription",
      "transcrire",
      "modèle",
      "model",
      "whisper",
      "parakeet",
      "qwen",
      "légère",
      "light",
      "nemotron",
      "dicow",
      "efficient",
      "multilingue",
      "multilingual",
      "serveur",
      "server",
      "machine",
      "gpu",
      "local",
      "vitesse",
      "speed",
    ],
    related: ["vocabulary", "live"],
  },
  {
    id: "model",
    page: "transcription",
    label: m.settings_model,
    words: ["modèle", "model", "télécharger", "download", "installer", "install", "ce mac"],
    requires: {
      id: "where",
      line: () =>
        m.settings_requires_choice({ setting: m.settings_model(), needed: m.compute_device() }),
    },
  },
  {
    id: "cloud",
    page: "transcription",
    label: m.cloud_title,
    words: ["cloud", "en ligne", "online", "abonnement", "subscription", "essai", "trial", "prix"],
  },
  {
    id: "subscription",
    page: "subscription",
    label: m.settings_subscription_title,
    words: [
      "facture",
      "invoice",
      "payer",
      "pay",
      "carte",
      "card",
      "stripe",
      "prix",
      "price",
      "fondateur",
      "founder",
      "résilier",
      "cancel",
      "heures",
      "hours",
    ],
  },
  {
    id: "vocabulary",
    page: "vocabulary",
    label: m.settings_vocabulary_title,
    words: ["mot", "word", "orthographe", "spelling", "nom propre", "jargon", "dictionnaire"],
    related: ["where"],
  },
  {
    id: "dictate",
    page: "dictation",
    label: m.settings_dictate_title,
    words: ["dicter", "dictate", "curseur", "cursor", "hex", "speech to text"],
  },
  {
    id: "dictate-shortcut",
    page: "dictation",
    label: m.settings_dictate_shortcut,
    words: ["raccourci", "shortcut", "touche", "key", "fn", "hotkey"],
  },
  {
    id: "dictate-mode",
    page: "dictation",
    label: m.settings_dictate_mode,
    words: ["maintenir", "hold", "appui", "tap", "double", "mains libres", "hands-free"],
  },
  {
    id: "dictate-model",
    page: "dictation",
    label: m.settings_dictate_model,
    words: [
      "modèle",
      "model",
      "whisper",
      "parakeet",
      "cohere",
      "nano",
      "importer",
      "import",
      "fichier",
      "file",
    ],
  },
  {
    id: "dictate-language",
    page: "dictation",
    label: m.settings_dictate_language,
    words: ["langue", "language", "automatique", "automatic"],
  },
  {
    id: "dictate-escape",
    page: "dictation",
    label: m.settings_dictate_escape,
    words: ["échap", "escape", "esc", "annuler", "cancel", "maintenir", "hold"],
  },
  {
    id: "dictate-sounds",
    page: "dictation",
    label: m.settings_dictate_sounds,
    words: ["son", "sound", "bip", "beep"],
  },
  {
    id: "dictate-output",
    page: "dictation",
    label: m.settings_dictate_output,
    words: [
      "coller",
      "paste",
      "copier",
      "copy",
      "presse-papiers",
      "clipboard",
      "résultat",
      "output",
    ],
  },
  {
    id: "dictate-cleanup",
    page: "dictation",
    label: m.settings_dictate_cleanup,
    words: [
      "nettoyer",
      "nettoyage",
      "clean up",
      "cleanup",
      "euh",
      "um",
      "réécrire",
      "rewrite",
      "claude",
      "qwen",
    ],
  },
  {
    id: "dictate-paste-last",
    page: "dictation",
    label: m.tray_dictate_paste_last,
    words: ["recoller", "paste again", "dernière dictée", "last dictation"],
  },
  {
    id: "journal",
    page: "journal",
    label: m.settings_journal,
    detail: m.settings_journal_detail,
    words: ["résumé", "summary", "engagement", "commitment", "tâche", "todo", "ia", "ai"],
  },
  {
    id: "call-offers",
    page: "listening",
    label: m.settings_call_offers,
    detail: m.settings_call_offers_detail,
    words: [
      "appel",
      "call",
      "réunion",
      "meeting",
      "zoom",
      "teams",
      "meet",
      "facetime",
      "notification",
      "encoche",
      "notch",
      "micro",
    ],
    related: ["notch"],
  },
  {
    id: "live",
    page: "listening",
    label: m.settings_live,
    detail: m.settings_live_detail,
    words: ["direct", "live", "temps réel", "realtime", "sous-titres", "captions", "micro"],
    related: ["where"],
  },
  {
    id: "annotation",
    page: "listening",
    label: m.settings_annotation,
    detail: m.settings_annotation_detail_no_draw,
    words: [
      "annoter",
      "annotate",
      "annotation",
      "appel",
      "call",
      "écran",
      "screen",
      "filmer",
      "film",
      "dessiner",
      "draw",
      "capture",
    ],
    related: [shortcutAnchor("annotation.start")],
  } satisfies SettingEntry,
  {
    id: "retention",
    page: "retention",
    label: m.settings_privacy_retention,
    words: [
      "durée",
      "duration",
      "conserver",
      "garder",
      "keep",
      "retention",
      "supprimer",
      "delete",
      "effacer",
      "jours",
      "days",
    ],
    related: ["backup-export"],
  },
  {
    id: "zones",
    page: "privacy",
    label: m.settings_privacy_zones,
    words: [
      "zone",
      "privée",
      "private",
      "pause",
      "ne pas enregistrer",
      "réseau",
      "wifi",
      "network",
      "horaires",
      "hours",
      "app",
      "site",
    ],
  },
  {
    id: "usage",
    page: "privacy",
    label: m.usage_title,
    words: ["anonyme", "anonymous", "rapport", "report", "télémétrie", "telemetry", "analytics"],
    related: ["statistics"],
  },
  {
    id: "dictation-apps",
    page: "privacy",
    label: m.settings_dictation_title,
    words: ["dictée", "dictation", "dicter", "clavier", "keyboard", "saisie", "typing"],
    related: ["dictation-voice"],
  },
  {
    id: "browser",
    page: "privacy",
    label: m.settings_browser_switch,
    words: ["navigateur", "browser", "extension", "safari", "chrome", "onglet", "tab", "youtube"],
  },
  {
    id: "recognition",
    page: "voices",
    label: m.settings_recognition,
    words: ["reconnaissance", "recognition", "qui parle", "speaker", "locuteur", "empreinte"],
  },
  {
    id: "voice-read",
    page: "voices",
    label: m.voice_read_title,
    words: ["ma voix", "my voice", "échantillon", "sample"],
  },
  {
    id: "dictation-voice",
    page: "voices",
    label: m.settings_voice_dictations,
    words: ["apprendre", "learn", "dictée", "dictation"],
    related: ["dictation-apps"],
  },
  {
    id: "notch",
    page: "voices",
    label: m.settings_notch_hover,
    words: ["encoche", "notch", "survol", "hover", "île", "island"],
    related: ["call-offers"],
  },
  {
    id: "phone",
    page: "phone",
    label: m.settings_phone_switch,
    words: ["synchronisation", "sync", "appairer", "pair", "qr", "réseau local", "wifi"],
  },
  {
    id: "tailscale",
    page: "phone",
    label: m.settings_phone_tailnet,
    detail: m.settings_phone_tailnet_detail,
    words: ["tailscale", "vpn", "à distance", "remote", "dehors", "away"],
    requires: {
      id: "phone",
      line: () =>
        m.settings_requires_on({
          setting: m.settings_phone_tailnet(),
          needed: m.settings_phone_switch(),
        }),
    },
  },
  {
    id: "agents",
    page: "agents",
    label: m.agents_access,
    words: [
      "mcp",
      "app",
      "apps",
      "claude code",
      "chatgpt",
      "codex",
      "cursor",
      "grok",
      "clé",
      "key",
      "token",
      "accès",
      "access",
    ],
    // No link to « Claude dans Sondine »: the two are apart on purpose (Téo, 2026-12-03).
  },
  {
    id: "chat",
    page: "ai",
    label: m.chat_access,
    words: [
      "demander",
      "ask",
      "journal",
      "discuter",
      "discussion",
      "chat",
      "assistant",
      "question",
      "qui écrit le journal",
      "rédacteur",
      "writer",
      "claude",
      "codex",
      "antigravity",
      "gemini",
      "google",
      "modèle",
      "model",
      "llm",
    ],
    related: ["journal"],
  },
  {
    id: "journal-model",
    page: "ai",
    label: m.ai_journal_model,
    words: ["sonnet", "opus", "haiku", "modèle du journal", "journal model", "qui écrit", "writer"],
  },
  {
    id: "ask-model",
    page: "ai",
    label: m.ai_ask_model,
    words: ["sonnet", "opus", "haiku", "effort", "réflexion", "thinking", "modèle", "model"],
  },
  {
    id: "statistics",
    page: "statistics",
    label: m.settings_tab_statistics,
    words: ["usage", "temps", "time", "parole", "speech", "mots", "words"],
  },
  {
    id: "backup-export",
    page: "data",
    label: m.backup_export_title,
    words: ["exporter", "export", "archive", "copie", "copy"],
    related: ["retention"],
  },
  {
    id: "backup-restore",
    page: "data",
    label: m.backup_restore_title,
    words: ["restaurer", "restore", "importer", "import", "récupérer", "recover"],
  },
  {
    id: "backup-previous",
    page: "data",
    label: m.backup_previous_title,
    words: ["précédent", "previous", "annuler", "undo", "ancien"],
    requires: {
      id: "backup-restore",
      line: () => m.settings_requires_restore({ setting: m.backup_previous_title() }),
    },
  },
  {
    id: "status",
    page: "advanced",
    label: m.settings_status_label,
    words: ["état", "status", "santé", "health", "helper", "permissions", "autorisations"],
  },
  {
    id: "diagnostic",
    page: "advanced",
    label: m.diagnostic_title,
    words: ["rapport", "report", "bug", "problème", "problem", "erreur", "error", "logs"],
  },
];

/** Settings ▸ Raccourcis anchors each shortcut's row by its action. */
export function shortcutAnchor(id: ShortcutId): string {
  return `shortcut-${id}`;
}

/** Every shortcut shown, found by its name and its words (Téo, 2026-12-02). */
const SHORTCUTS: readonly SettingEntry[] = SHORTCUT_IDS.map((id) => ({
  id: shortcutAnchor(id),
  page: "shortcuts",
  label: SHORTCUT_ACTIONS[id].label,
  ...(SHORTCUT_ACTIONS[id].detail === undefined ? {} : { detail: SHORTCUT_ACTIONS[id].detail }),
  words: [...SHORTCUT_ACTIONS[id].keywords, "raccourci", "shortcut", "touche", "key"],
}));

export const SETTINGS: readonly SettingEntry[] = [...LISTED, ...SHORTCUTS];

/** Lowercase, without accents, apostrophes as spaces: « Où » finds « ou », « l’iPhone » « iphone ». */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’'`\-–—_.,;:!?()«»"]/gu, " ")
    .toLocaleLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

/** Each query word starts a word of the text. */
function startsWords(text: string, query: readonly string[]): boolean {
  const words = ` ${text}`;
  return query.every((part) => words.includes(` ${part}`));
}

export interface SettingFound {
  readonly entry: SettingEntry;
  /** The other word it was found by, when its name was not: « micro ». */
  readonly by: string | null;
}

/**
 * The settings a query finds, best first: by their name, then their page's
 * title, then one of their other words, then all that names them together
 * (« zone wifi »). Every word of the query must be found. Empty under two
 * letters.
 */
export function findSettings(
  query: string,
  pageTitle: (page: SettingsPage) => string,
  entries: readonly SettingEntry[] = SETTINGS,
): SettingFound[] {
  const folded = fold(query);
  if (folded.length < 2) return [];
  const parts = folded.split(" ");
  const scored: { found: SettingFound; score: number; at: number }[] = [];
  entries.forEach((entry, at) => {
    const label = fold(entry.label());
    const title = fold(pageTitle(entry.page));
    const words = [...entry.words, ...PAGE_WORDS[entry.page]];
    const detail = entry.detail === undefined ? "" : fold(entry.detail());
    // Every word of the query, somewhere in what names the setting.
    const all = [label, title, ...words.map(fold), detail].join(" ");
    if (!startsWords(all, parts)) return;
    const word = words.find((each) => startsWords(fold(each), parts));
    const score = label.startsWith(folded)
      ? 5
      : startsWords(label, parts)
        ? 4
        : startsWords(title, parts)
          ? 3
          : word !== undefined
            ? 2
            : 1;
    scored.push({ found: { entry, by: score === 2 ? (word ?? null) : null }, score, at });
  });
  return scored.toSorted((a, b) => b.score - a.score || a.at - b.at).map((each) => each.found);
}

/** The settings `id` leads to, as the index has them. */
export function relatedOf(id: string): SettingEntry[] {
  const related = SETTINGS.find((entry) => entry.id === id)?.related ?? [];
  return related.flatMap((other) => SETTINGS.filter((entry) => entry.id === other));
}

/** Where the query's first word starts a word of `text`, by folded letters. */
export function matchRange(text: string, query: string): { start: number; end: number } | null {
  const [first] = fold(query).split(" ");
  if (first === undefined || first === "") return null;
  // Folding keeps one letter per letter here (accents drop, apostrophes become spaces).
  const folded = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’'`\-–—_.,;:!?()«»"]/gu, " ")
    .toLocaleLowerCase();
  if (folded.length !== text.length) return null;
  let at = folded.indexOf(first);
  while (at > 0 && folded[at - 1] !== " ") at = folded.indexOf(first, at + 1);
  return at < 0 ? null : { start: at, end: at + first.length };
}
