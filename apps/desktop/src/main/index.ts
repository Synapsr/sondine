import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  app,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  Notification,
  powerMonitor,
  screen,
  session,
  shell,
  webContents,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
} from "electron";
import type { CallContext, ContextOngoingResult, KeepRecentResult } from "@sondine/api";
import { MODEL_CATALOG } from "@sondine/engines";
// oxlint-disable-next-line import/default -- electron-vite turns `?modulePath` into the bundle's path.
import coreModulePath from "../core/index?modulePath";
import { m } from "../renderer/paraglide/messages.js";
import {
  EDIT_COMMAND_CHANNEL,
  FLOW_LAB_CHANGED_CHANNEL,
  FLOW_LAB_CHANNEL,
  NOTCH_LAB_CHANGED_CHANNEL,
  NOTCH_LAB_CHANNEL,
  NAVIGABLE_PATH,
  NAVIGATE_CHANNEL,
  SETTINGS_PATH,
  APP_ICON_CHANNEL,
  PASTED_FILES_CHANNEL,
  PICK_APP_CHANNEL,
  LOGIN_ITEM_CHANNEL,
  NOTIFICATION_PERMISSION_CHANNEL,
  NOTIFICATION_SETTINGS_CHANNEL,
  HAPTIC_CHANNEL,
  LANGUAGE_CHANNEL,
  SHORTCUTS_CHANGED_CHANNEL,
  PORT_REQUEST_CHANNEL,
  type AppInfo,
  type EditCommand,
} from "../shared/bridge";
import { islandCard, islandView, type IslandCardAction } from "../shared/call-island";
import { systemLanguage, type Language } from "../shared/language";
import { devFakeCodex } from "../shared/dev-providers";
import { callMenu, callView } from "../shared/call-menu";
import { keepFeedback } from "../shared/keep-recent";
import {
  annotateShortcut,
  mainAccelerators,
  type MainAccelerators,
} from "../shared/main-shortcuts";
import {
  ackFrom,
  isReleaseBuild,
  isReleasePage,
  relaunchFrom,
  releasePage,
  isChangelogPage,
  showsUpdateNote,
  devUpdateReady,
  testUpdateFeed,
  type Relaunch,
} from "../shared/updates";
import { statsEndpoint } from "../shared/stats";
import { isContactMail, ISSUES_PAGE } from "../shared/contact";
import { isCloudPrivacy, isCloudWaitlist, isComputeGuide } from "../shared/cloud";
import { isIphoneAppStore } from "../shared/iphone-app";
import { devCleanup } from "../shared/dictation-keys";
import type { CoreToMain, HelperProcessInfo, PrivacyPane } from "../shared/core-messages";
import { DATA_LAYOUT } from "../shared/data-layout";
import { isGraphicalSignIn } from "../shared/graphical";
import { iconTarget } from "./app-icon-ref";
import { appIcon } from "./app-icons";
import { applicationMenu } from "./app-menu";
import { openFeedbackWindow } from "./feedback-window";
import { isOpenCopy, readClipboard } from "./context-files";
import { pastedFiles } from "./pasted-files";
import { opensNoBrowser } from "./no-browser";
import { pickApp } from "./pick-app";
import { startCoreProcess } from "./core-process";
import { createCoreStatusTracker } from "./core-status";
import {
  dataPaths,
  resolveDataDirectory,
  sandboxedHelperCanReach,
  TEAM_ID,
} from "./data-directory";
import { loadGroupContainerAccess } from "./group-container";
import { runWindowSmoke } from "./dev-smoke";
import { createHelperSupervisor, type HelperCommand } from "./helper-supervisor";
import { launchReason, openedByLoginwindow, whenInFront, type FrontApp } from "./launch";
import { appLanguageState } from "./language-choice";
import { loginItems } from "./login-item";
import { log } from "./log";
import { createMediaRelay, handleMediaRequest } from "./media-protocol";
import { createIslandIcons } from "./island-icons";
import { createNotch } from "./notch";
import { createAnnotate } from "./annotate";
import { fileAnnotateTrace } from "./annotate-trace";
import { createDictation } from "./dictation";
import { addFromNotch } from "./notch-context";
import { loadHaptic } from "./haptic";
import { loadNotificationPermission } from "./notification-permission";
import { createCallOfferNotice, noticeId, type CallOfferAnswer } from "./call-offer-notice";
import { installVadModel, modelsDirectory } from "./models-directory";
import { ownProcessIds, sameIds } from "./own-processes";
import { refreshPidsOnPlayback } from "./playback-refresh";
import {
  aecTool,
  annotateTool,
  agentRelay,
  writeFakeCodexLauncher,
  browserExtension,
  browserRelay,
  bundledVadModel,
  fakeHelperScript,
  helperExecutable,
  liveExecutable,
  migrationsDirectory,
  notchTool,
  dictationTool,
  transcribeExecutable,
  dicowExecutable,
  readableExecutable,
  phoneRelay,
  preloadScript,
  rendererDirectory,
  speechExecutable,
  textServer,
  voiceTool,
  trayIconDirectory,
} from "./paths";
import { brokerPort } from "./port-broker";
import { frameIdentity, judgePortRequest } from "./port-request";
import { forwardPowerEvents, idleSnapshot, powerSnapshot } from "./power";
import {
  hardenSession,
  hardenWebContents,
  registerSchemes,
  serveEpisodeMedia,
  serveRenderer,
} from "./security";
import {
  askSavePath,
  ExportConfirmations,
  exportEpisodeAudio,
  exportText,
  removeSharedFiles,
} from "./exports";
import { applyStagedRestore } from "./restore-swap";
import { staleNotices } from "./stale-notices";
import { confirmAndForget } from "./forget";
import { createSondineTray, trayLabel } from "./tray";
import { pasteFeedback } from "./paste-context";
import { mayRecord, trayState } from "./tray-state";
import {
  APP_ORIGIN,
  appUrlGuard,
  externalLinkGuard,
  mediaInitiatorGuard,
  requestGuard,
} from "./url-guard";
import { loadUpdateAddon } from "./update-addon";
import { installRefusal, relaunchCommand, startRelaunch, stillSigned } from "./update-install";
import { updateTarget } from "./update-target";
import { createVoiceRecorder } from "./voice-read";
import { createMainWindow, keepWindowState } from "./window";

// Electron main: a thin supervisor (ADR 003). It owns the tray, the window,
// power events, the capture helper's process and the core utility process,
// and brokers one MessagePort per page between the renderer and core. It
// holds no business logic and no database, and is not on the capture path;
// for playback it only relays byte ranges between the window and core.

const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const useFakeHelper = !app.isPackaged && process.env.SONDINE_FAKE_HELPER === "1";
// SONDINE_HELPER_HAL=fake runs the real helper without audio hardware or
// permission prompts. Development only: a packaged app always uses Core Audio.
const helperHal = process.env.SONDINE_HELPER_HAL;
// SONDINE_UX_BACKUP_FILE answers the backup's save and open panels with one
// path, and a staged restore quits without relaunching, for the captures on
// invented data (scripts/ux). Development only.
const uxBackupFile = app.isPackaged ? undefined : process.env.SONDINE_UX_BACKUP_FILE;
const useFakeHal = !app.isPackaged && helperHal === "fake";
// SONDINE_FLOW_LAB_DIR: this app is the flow lab (scripts/dev-lab.mjs, ADR
// 049), its folder prepared there. Development only.
const flowLabRoot =
  import.meta.env.DEV && !app.isPackaged ? process.env.SONDINE_FLOW_LAB_DIR : undefined;
// Its home is the lab's (dev-lab.mjs sets HOME): models, agents' settings and
// browsers' manifests stay there. Electron does not read HOME itself.
const flowLabHome = flowLabRoot === undefined ? undefined : process.env.HOME;
if (flowLabHome !== undefined) {
  const appData = join(flowLabHome, "Library", "Application Support");
  mkdirSync(appData, { recursive: true });
  app.setPath("home", flowLabHome);
  app.setPath("appData", appData);
}

const groupContainer = loadGroupContainerAccess();
const dataDirectory = resolveDataDirectory({
  isPackaged: app.isPackaged,
  appDataDir: app.getPath("appData"),
  override: process.env.SONDINE_DATA_DIR,
  groupContainer,
});
// Development keeps Chromium's own profile next to its data, away from a
// packaged Sondine's profile. This also scopes the single-instance lock.
if (!app.isPackaged) app.setPath("userData", join(dataDirectory.path, "electron"));
// Unpackaged (dev, the flow lab), the Mac's login items are never written (login-item.ts).
const loginItem = loginItems({
  isPackaged: app.isPackaged,
  read: () => app.getLoginItemSettings().openAtLogin,
  write: (open) => app.setLoginItemSettings({ openAtLogin: open }),
});

if (app.requestSingleInstanceLock()) {
  registerSchemes();
  // Closing the window destroys the renderer, not the app: it stays in the Dock and the menu bar.
  app.on("window-all-closed", () => undefined);
  // A throw inside start() must exit too, not leave a windowless process behind.
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      log.error("main.fatal", { message: error instanceof Error ? error.message : String(error) });
      app.exit(1);
    });
} else {
  app.quit();
}

/**
 * The user's home. A development app follows HOME, as core's `homedir()`
 * does, so a lab that gives itself a home of its own (scripts/dev-lab.mjs,
 * scripts/dev-dictation-lab.mjs) never reads or writes the user's models;
 * Electron's own answer ignores HOME.
 */
function homeFolder(): string {
  const home = process.env.HOME;
  return !app.isPackaged && home !== undefined && home !== "" ? home : app.getPath("home");
}

const privacyPanes: Record<PrivacyPane, string> = {
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  // "Screen & System Audio Recording", which lists system audio capture.
  "system-audio": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  keyboard: "x-apple.systempreferences:com.apple.Keyboard-Settings.extension",
};

/** The VAD model the packaged helper can read (ADR 013); null in development or on failure. */
function installedVadModel(): string | null {
  const bundled = bundledVadModel();
  if (bundled === null) return null;
  const installed = installVadModel(bundled, modelsDirectory(app.getPath("home")));
  if (!installed.ok) {
    log.warn("models.vad-install-failed", { error: installed.error });
    return null;
  }
  log.info("models.vad", { path: installed.path, copied: installed.copied ? 1 : 0 });
  return installed.path;
}

function start(): void {
  // Sondine is in the Dock (ADR 003). A development build is Electron.app,
  // which stays out of it.
  if (!app.isPackaged) app.setActivationPolicy("accessory");
  /** The page decides: undo typing in a field, or the user's last edit (⌘Z history). */
  const sendEdit = (command: EditCommand) =>
    webContents.getFocusedWebContents()?.send(EDIT_COMMAND_CHANNEL, command);
  // Sondine's language (shared/language.ts): the user's choice, kept for the
  // launches without a window, else the Mac's. The window sends its choice at
  // each load and on a change (LANGUAGE_CHANNEL).
  const macLanguage = systemLanguage(app.getPreferredSystemLanguages());
  const language = appLanguageState(join(app.getPath("userData"), "language.json"), macLanguage);
  let locale: Language = language.current();
  log.info("language", { language: locale, chosen: language.chosen() ?? "none" });
  // The keys main shows and registers (Settings ▸ Raccourcis): the defaults
  // until core answers, then the user's, read again when the window changes them.
  let accelerators: MainAccelerators = mainAccelerators({});
  const installMenu = () =>
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        applicationMenu(locale, {
          edit: sendEdit,
          settings: () => openWindow(SETTINGS_PATH),
          settingsAccelerator: accelerators.settings,
          feedback: () =>
            openFeedbackWindow(locale, {
              title: m.feedback_title({}, { locale }),
              unreachable: m.feedback_unreachable({}, { locale }),
            }),
          development: !app.isPackaged,
        }),
      ),
    );
  installMenu();

  const reachable = !app.isPackaged || sandboxedHelperCanReach(dataDirectory);
  // A packaged helper is sandboxed: outside the group container it cannot start.
  (reachable ? log.info : log.warn)("data.directory", {
    path: dataDirectory.path,
    kind: dataDirectory.kind,
    reason: dataDirectory.reason,
  });
  const paths = dataPaths(dataDirectory.path);
  mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
  // A restore core staged before the relaunch (ADR 048): the data is swapped
  // now, before the helper or core opens any of it.
  // When it cannot finish, nothing starts: no core may write a new database
  // among half-moved folders.
  try {
    const swap = applyStagedRestore(paths.root);
    if (swap.kind !== "none") log.info("backup.swap", { ...swap });
  } catch (error) {
    logFailure("backup.swap")(error);
    dialog.showErrorBox(
      m.backup_swap_failed_title({}, { locale }),
      m.backup_swap_failed_detail({ folder: paths.root }, { locale }),
    );
    app.exit(1);
    return;
  }

  const isAppUrl = appUrlGuard(devServerUrl);
  const licenses = externalLinkGuard(MODEL_CATALOG.map((artifact) => artifact.license.url));
  // Model licenses, the release pages the update check points to, the site's changelog, the cloud's
  // sign-up page, its privacy and the guide to one's own machine (shared/cloud.ts), the iPhone app's
  // App Store page, and in development the sign-in page of
  // Graphical's theme editor (ADR 033).
  const isExternalLink = (url: string) =>
    !opensNoBrowser() &&
    (licenses(url) ||
      isReleasePage(url) ||
      isChangelogPage(url) ||
      isContactMail(url) ||
      url === ISSUES_PAGE ||
      isCloudWaitlist(url) ||
      isCloudPrivacy(url) ||
      isComputeGuide(url) ||
      isIphoneAppStore(url) ||
      (import.meta.env.DEV && devServerUrl !== undefined && isGraphicalSignIn(url)));
  hardenSession(session.defaultSession, requestGuard(devServerUrl));
  app.on("web-contents-created", (_event, contents) =>
    hardenWebContents(contents, isAppUrl, isExternalLink),
  );
  if (devServerUrl === undefined) serveRenderer(rendererDirectory());
  // Episode audio, in development too: main relays byte ranges, core reads them.
  const media = createMediaRelay({ send: (message) => core.send(message) });
  // A transcript is written only once core says nothing was deleted meanwhile.
  const confirmations = new ExportConfirmations((message) => core.post(message));
  const isMediaInitiator = mediaInitiatorGuard(devServerUrl);
  serveEpisodeMedia((request) =>
    handleMediaRequest(request, { relay: media, isAllowedInitiator: isMediaInitiator }),
  );

  const appInfo: AppInfo = {
    systemLanguage: macLanguage,
    appVersion: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
  };

  let window: BrowserWindow | null = null;
  let quitting = false;
  let updateAcknowledged = false;
  /** Development only. */
  let stopNotchLab: () => void = () => undefined;
  let helperInfo: HelperProcessInfo | null = null;
  let reportedPids: readonly number[] = [];
  let coreStarts = 0;
  /** Core's exits nobody asked for that no core has heard of yet. */
  let coreCrashes = 0;

  // Annotating calls (ADR 065): `sondine-annotate` while it is on and a call is recorded.
  const annotate = createAnnotate({
    binary: annotateTool(),
    // The annotation lab's app (dev:annotate-lab --app): a scripted gesture in each call.
    demo: !app.isPackaged && process.env.SONDINE_ANNOTATE_DEMO === "1",
    folder: join(paths.root, DATA_LAYOUT.annotationsDir),
    core: {
      started: (input) =>
        void core.client()?.annotation.started(input).catch(logFailure("annotation.started")),
      finished: async (input) => {
        await core.client()?.annotation.finished(input).catch(logFailure("annotation.finished"));
      },
      words: async (input) => {
        const client = core.client();
        if (client === null) return { segments: [], words: [], estimated: false };
        return client.annotation.words(input);
      },
    },
    log: (event, fields) => log.info(event, fields),
    trace: fileAnnotateTrace(join(paths.root, DATA_LAYOUT.annotateTraceFile)),
  });

  // Sondine's own dictation (ADR 056): `sondine-dictation` while it is on.
  const dictation = createDictation({
    binary: dictationTool(),
    core: {
      start: (id, appBundleId) =>
        void core
          .client()
          ?.dictation.start({ id, appBundleId })
          .catch(logFailure("dictation.start")),
      stop: (id, spoiled) =>
        void core.client()?.dictation.stop({ id, spoiled }).catch(logFailure("dictation.stop")),
      cancel: (id, reason) =>
        void core.client()?.dictation.cancel({ id, reason }).catch(logFailure("dictation.cancel")),
      delivered: (id, outcome, appBundleId) =>
        void core
          .client()
          ?.dictation.delivered({ id, outcome, appBundleId })
          .catch(logFailure("dictation.delivered")),
      native: (native) =>
        void core.client()?.dictation.native(native).catch(logFailure("dictation.native")),
      keyTrace: (input) =>
        void core.client()?.dictation.keyTrace(input).catch(logFailure("dictation.key-trace")),
      pasteLast: () =>
        void core.client()?.dictation.pasteLast().catch(logFailure("dictation.paste-last")),
    },
    labels: () => ({
      copied: m.dictate_copied({}, { locale }),
      secureInput: m.dictate_secure_input({}, { locale }),
      error: m.dictate_error({}, { locale }),
      nothingHeard: m.dictate_nothing_heard({}, { locale }),
      noMicrophone: m.dictate_no_microphone({}, { locale }),
      noModel: m.dictate_no_model({}, { locale }),
      kept: m.dictate_kept({}, { locale }),
      limit: m.dictate_limit({}, { locale }),
      cleaning: m.dictate_cleaning({}, { locale }),
      raw: m.dictate_raw({}, { locale }),
    }),
    onPid: () => refreshOwnPids(),
    log: (event, fields) => log.info(event, fields),
  });
  const tray = createSondineTray(trayIconDirectory(), () => locale, {
    pause: (untilMs) =>
      void core
        .client()
        ?.listening.pause(untilMs === null ? { scope: "all" } : { scope: "all", untilMs })
        .catch(logFailure("tray.pause")),
    resume: () =>
      void core.client()?.listening.resume({ scope: "all" }).catch(logFailure("tray.resume")),
    forget: (minutes) => {
      const client = core.client();
      if (client === null) return;
      void confirmAndForget(client, minutes, locale).catch(logFailure("tray.forget"));
    },
    open: () => openWindow(),
    openEpisode: (episodeId) => openWindow(`/episode/${episodeId}`),
    openPerson: (personId) => openWindow(`/people/${personId}`),
    dismissCall: (callId) =>
      void core.client()?.calls.dismiss({ callId }).catch(logFailure("tray.dismiss-call")),
    answerCall: (callId, answer) => answerCallOffer(callId, answer),
    lift: (occurrenceIds) => {
      const client = core.client();
      for (const occurrenceId of occurrenceIds) {
        void client?.privacy.lift({ occurrenceId }).catch(logFailure("tray.lift"));
      }
    },
    installUpdate: () =>
      void core.client()?.updates.install().catch(logFailure("tray.install-update")),
    pasteContext: () => void pasteContext(),
    keepRecent: () => void keepRecent(),
    accelerators: () => accelerators,
    pasteLastDictation: () =>
      void core.client()?.dictation.pasteLast().catch(logFailure("tray.dictation-paste-last")),
    dictationOn: () => dictation.on(),
    quit: () => app.quit(),
  });
  /** ⌃⌥⌘V or the menu bar: the clipboard, to the conversation going on (ADR 024). */
  async function pasteContext(): Promise<void> {
    const client = core.client();
    let result: ContextOngoingResult | null = null;
    try {
      result = client === null ? null : await client.context.pasteOngoing();
    } catch (error) {
      logFailure("tray.paste-context")(error);
    }
    tray.flash(pasteFeedback(result, locale));
  }
  /** ⌃⌥⌘K or the menu bar: the last 2 minutes are kept (plan.md, Later 1). */
  async function keepRecent(): Promise<void> {
    const client = core.client();
    let result: KeepRecentResult | null = null;
    try {
      result = client === null ? null : await client.episodes.keepRecent();
    } catch (error) {
      logFailure("tray.keep-recent")(error);
    }
    tray.flash(keepFeedback(result, locale));
  }
  // Another app holding a shortcut keeps it: the menu bar item still works.
  let registered: string[] = [];
  const registerGlobals = () => {
    for (const shortcut of registered) globalShortcut.unregister(shortcut);
    registered = [];
    for (const [shortcut, run] of [
      [accelerators.paste, pasteContext],
      [accelerators.keep, keepRecent],
    ] as const) {
      if (shortcut === null) continue;
      if (globalShortcut.register(shortcut, () => void run())) registered.push(shortcut);
      else log.warn("shortcut.taken", { shortcut });
    }
  };
  registerGlobals();
  /**
   * The user's keys, from core: the menu, the menu bar, the shortcuts from
   * any app and the annotation key (ADR 065) follow.
   */
  const readShortcuts = async () => {
    try {
      const overrides = await core.client()?.shortcuts.get();
      if (overrides === undefined) return;
      accelerators = mainAccelerators(overrides);
      annotate.shortcut(annotateShortcut(overrides));
      installMenu();
      registerGlobals();
      updateTray();
    } catch (error) {
      logFailure("shortcuts.read")(error);
    }
  };
  const coreStatus = createCoreStatusTracker({
    onChange: () => updateTray(),
    onStreamEnd: (message) => log.info("tray.status-stream-ended", { message }),
  });
  // Who the call going on may be with (ADR 025), for the menu bar and the
  // notch. A stream that ends takes the call with it: nothing shows that
  // core no longer maintains.
  const callContext = createCoreStatusTracker<CallContext>({
    onChange: () => updateTray(),
    onStreamEnd: (message) => log.info("tray.call-stream-ended", { message }),
    clearOnEnd: true,
  });
  /** The island's cards already said (ADR 036). */
  const cardsDone = new Set<string>();
  const notch = createNotch({
    binary: notchTool(),
    actions: {
      openEpisode: (episodeId) => openWindow(`/episode/${episodeId}`),
      openPerson: (personId) => openWindow(`/people/${personId}`),
      dismissCall: (callId) =>
        void core.client()?.calls.dismiss({ callId }).catch(logFailure("notch.dismiss-call")),
      setCall: (callId, on) => answerCallOffer(callId, on ? "listen" : "skip"),
      muteCall: (callId) => answerCallOffer(callId, "mute"),
      endEpisode: (episodeId) => void endEpisode(episodeId),
      resume: () =>
        void core.client()?.listening.resume({ scope: "all" }).catch(logFailure("notch.resume")),
      cardDone: (key) => {
        cardsDone.add(key);
        updateTray();
      },
      addContext: (target, gift) =>
        addFromNotch(
          core.client()?.context ?? null,
          target,
          gift,
          locale,
          logFailure("notch.add-context"),
        ),
    },
    icon: createIslandIcons(() => updateTray()),
    onAvailable: () => updateTray(),
    log: (event, fields) => log.info(event, fields),
  });
  /** « Terminer » (ADR 044), from the island or a notification. */
  async function endEpisode(episodeId: number): Promise<void> {
    try {
      const result = await core.client()?.episodes.end({ episodeId });
      if (result?.ended === true) tray.flash(m.episode_ended({}, { locale }));
    } catch (error) {
      logFailure("notch.end-episode")(error);
    }
  }
  function cardAction({ action, episodeId }: IslandCardAction): void {
    if (action === "resume") {
      void core.client()?.listening.resume({ scope: "all" }).catch(logFailure("notice.resume"));
    } else if (episodeId !== null) {
      if (action === "end-episode") void endEpisode(episodeId);
      else openWindow(`/episode/${episodeId}`);
    }
  }
  // What the island says, as notifications where it does not show (ADR 036).
  const callOfferNotice = createCallOfferNotice({
    locale: () => locale,
    answer: (callId, answer) => answerCallOffer(callId, answer),
    card: cardAction,
    supported: () => Notification.isSupported(),
    create: (options) => {
      const notification = new Notification({
        id: options.id,
        title: options.title,
        body: options.body,
        actions: [...options.actions],
      });
      return {
        onAction: (listener) =>
          notification.on("action", (details) => listener(details.actionIndex)),
        onShow: (listener) => notification.on("show", () => listener()),
        onFailed: (listener) => notification.on("failed", (_event, error) => listener(error)),
        show: () => notification.show(),
        close: () => {
          notification.close();
          Notification.remove(options.id);
        },
      };
    },
    log: (event, fields) => log.info(event, fields),
  });
  // What an earlier run left in Notification Center with nothing behind it
  // (stale-notices.ts): an offer no one answers (the current one, if any, is
  // shown again), and 0.18's « Votre journée » notes, a note withdrawn.
  if (Notification.isSupported()) {
    void Notification.getHistory()
      .then((delivered) => {
        const offer = coreStatus.current()?.listening.callOffer;
        const current = offer === undefined || offer === null ? null : noticeId(offer);
        const stale = staleNotices(
          delivered.map((n) => n.id),
          current,
        );
        if (stale.length > 0) Notification.remove(stale);
      })
      .catch(logFailure("call-offer.history"));
  }
  /** The user's answer to a call notice, from the island, the notification or the menu bar. */
  function answerCallOffer(callId: string, answer: CallOfferAnswer): void {
    const client = core.client();
    if (client === null) return;
    switch (answer) {
      case "listen":
        void client.callOffers.listen({ callId }).catch(logFailure("call-offer.listen"));
        return;
      case "skip":
        void client.callOffers.skip({ callId }).catch(logFailure("call-offer.skip"));
        return;
      case "resume":
        void client.listening.resume({ scope: "all" }).catch(logFailure("call-offer.resume"));
        return;
      case "mute":
        void client.callOffers
          .decline({ callId, forApp: true })
          .catch(logFailure("call-offer.mute"));
        return;
    }
  }
  // A lid opened or a display plugged in may bring a notch back.
  screen.on("display-added", () => notch.screensChanged());
  screen.on("display-removed", () => notch.screensChanged());
  screen.on("display-metrics-changed", () => notch.screensChanged());
  function updateTray(): void {
    const status = coreStatus.current();
    const context = callContext.current();
    const call = callView(context, locale, Date.now());
    // Only while core is down: a running core reports the spool's own state.
    tray.update(
      status,
      helperInfo,
      coreStatus.crashLoop(),
      status === null && dataDiskFull(paths.root),
      callMenu(call),
    );
    const state = trayState(status, helperInfo, coreStatus.crashLoop(), false);
    const listening = status?.listening ?? null;
    // A call with its recording: the annotation key exists (ADR 065).
    annotate.call(listening?.call?.episodeId ?? null);
    const card = listening === null ? null : islandCard(listening, locale, Date.now(), cardsDone);
    notch.update(
      islandView({
        listening,
        capture: {
          mayRecord: mayRecord(state),
          paused: state === "paused",
          label: trayLabel(state, locale, listening?.pausedUntilMs ?? null),
        },
        people: call,
        card,
        openOnHover: context?.notch.openOnHover ?? true,
        locale,
      }),
    );
    const offer = listening?.callOffer ?? null;
    const island = notch.available();
    // Not known yet: the helper answers in a moment, and this runs again.
    if (island === null && (offer !== null || card !== null)) return;
    // With another display, the one in use may not be the notch's.
    // What the island said before its helper failed is not said again.
    const elsewhere = (subject: string) =>
      island === true ? screen.getAllDisplays().length > 1 : !notch.said(subject);
    callOfferNotice.update(
      offer !== null && elsewhere(offer.callId) ? offer : null,
      card !== null && elsewhere(card.key) ? card : null,
    );
  }

  function helperCommand(): HelperCommand {
    if (helperHal !== undefined && !useFakeHal)
      log.warn("helper.hal-ignored", { hal: helperHal, packaged: app.isPackaged ? 1 : 0 });
    const args = [
      "serve",
      "--socket",
      paths.audioSocket,
      "--data",
      paths.root,
      ...(useFakeHal ? ["--hal", "fake"] : []),
    ];
    const fake = useFakeHelper ? fakeHelperScript() : null;
    if (useFakeHelper && fake === null)
      log.warn("helper.fake-missing", { hint: "run through electron-vite dev" });
    if (fake !== null) {
      log.info("helper.fake", { script: fake });
      // Electron's own binary runs the fake as plain Node (development only: the fuse is off when packaged).
      return {
        executable: process.execPath,
        args: [fake, ...args],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      };
    }
    const model = installedVadModel();
    return {
      executable: helperExecutable(),
      args,
      env: model === null ? process.env : { ...process.env, SONDINE_VAD_MODEL: model },
    };
  }

  const helper = createHelperSupervisor({
    command: helperCommand(),
    log: (event, fields) => log.info(event, fields),
    onChange: (info) => {
      helperInfo = info;
      core.post({ type: "helper-process", info });
      updateTray();
      refreshOwnPids();
    },
  });

  const speechBinary = speechExecutable();
  log.info("speech.executable", { path: speechBinary });
  const transcribeBinary = transcribeExecutable();
  log.info("transcribe.executable", { path: transcribeBinary });
  const dicowBinary = dicowExecutable();
  log.info("dicow.executable", { path: dicowBinary });
  const readableBinary = readableExecutable();
  log.info("readable.executable", { path: readableBinary });
  const liveBinary = liveExecutable();
  log.info("live.executable", { path: liveBinary });
  // The flow lab reads a voice with its fakes (scripts/lab-fakes): no microphone, no model.
  const labVoice = flowLabRoot === undefined ? undefined : process.env["SONDINE_FLOW_LAB_VOICE"];
  const voice = labVoice === undefined ? voiceTool() : { binary: labVoice, model: "unused" };
  log.info("voice.tool", { path: voice?.binary ?? null });
  const text = textServer(homeFolder());
  log.info("text.server", { path: text?.binary ?? null });
  const relay = agentRelay(sandboxedHelperCanReach(dataDirectory));
  log.info("agents.relay", { path: relay?.path ?? null });
  // « Codex (labo) », only in a development build that asked for it (ADR 063).
  const fakeCodex = devFakeCodex({
    packaged: app.isPackaged,
    dev: import.meta.env.DEV,
    env: process.env,
  })
    ? writeFakeCodexLauncher(join(dataDirectory.path, "run", "dev"))
    : null;
  if (fakeCodex !== null) log.info("agents.dev-fake-codex", { path: fakeCodex });
  const browserHost = browserRelay(sandboxedHelperCanReach(dataDirectory));
  const extension = browserExtension();
  log.info("browser.relay", { path: browserHost?.path ?? null, extension: extension !== null });
  // The flow lab advertises nothing on the network: no phone sync there.
  const lan = flowLabRoot === undefined ? phoneRelay(sandboxedHelperCanReach(dataDirectory)) : null;
  log.info("phone.relay", { path: lan?.path ?? null });
  // Updates (ADR 045): whether this app can replace itself, and how.
  const updateAddon = loadUpdateAddon();
  const testFeed = testUpdateFeed();
  const updateApp = updateTarget({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    released: updateAddon !== null && (isReleaseBuild() || testFeed !== null),
    team: groupContainer?.teamIdentifier() ?? null,
    expectedTeam: TEAM_ID,
    dataDirectory: paths.root,
  });
  log.info("updates.target", { blocked: updateApp.blocked });
  // The voice read's recorder (ADR 034): the helper's binary, on the same hardware;
  // in the flow lab, its fake.
  const labRecorder =
    flowLabRoot === undefined ? undefined : process.env["SONDINE_FLOW_LAB_RECORDER"];
  const recorderExecutable = labRecorder ?? helperExecutable();
  const voiceRecorder =
    (useFakeHelper && labRecorder === undefined) || !existsSync(recorderExecutable)
      ? null
      : createVoiceRecorder({
          executable: recorderExecutable,
          args: useFakeHal ? ["--hal", "fake"] : [],
          directory: join(paths.root, DATA_LAYOUT.voiceReadDir),
          post: (message) => core.post(message),
          log: (event, fields) => log.info(event, fields),
        });
  const core = startCoreProcess({
    modulePath: coreModulePath,
    args: {
      dataDir: paths.root,
      migrationsDir: migrationsDirectory(),
      helperSocket: paths.audioSocket,
      appVersion: app.getVersion(),
      macosVersion: process.getSystemVersion(),
      statsEndpoint: statsEndpoint(app.isPackaged),
      updateBlock: updateApp.blocked,
      updateTestFeed: testFeed,
      updateNote: showsUpdateNote(app.isPackaged, process.env),
      updateReady: devUpdateReady(app.isPackaged, process.env),
      cleanupDev: devCleanup(app.isPackaged, process.env),
      modelsDir: modelsDirectory(homeFolder()),
      speechBinary,
      transcribeBinary,
      dicowBinary,
      readableBinary,
      liveBinary,
      voiceBinary: voice?.binary ?? null,
      voiceModel: voice?.model ?? null,
      aecBinary: aecTool(),
      annotateBinary: annotateTool(),
      textServer: text?.binary ?? null,
      textSocket: text?.socket ?? null,
      agentRelay: relay?.path ?? null,
      agentRelaySocketArgument: relay?.socketArgument ?? false,
      devFakeCodex: fakeCodex,
      browserRelay: browserHost?.path ?? null,
      browserRelaySocketArgument: browserHost?.socketArgument ?? false,
      browserExtension: extension,
      phoneRelay: lan?.path ?? null,
      phoneRelayLoopback: lan?.loopback ?? false,
      voiceRecorder: voiceRecorder !== null,
    },
    onMessage: handleCoreMessage,
    onStarted: (client) => {
      coreStarts += 1;
      core.post({ type: "helper-process", info: helper.info() });
      core.post(powerSnapshot(powerMonitor.isOnBatteryPower() ? "on-battery" : "on-ac"));
      reportedPids = [];
      refreshOwnPids();
      void coreStatus.follow(() => client.status.watch());
      void callContext.follow(() => client.calls.watch());
      // Core went away on its own: the next one hears each time (ADR 042).
      for (; coreCrashes > 0; coreCrashes -= 1) {
        void client.usage
          .processCrashed({ process: "core" })
          .catch(logFailure("usage.core-crashed"));
      }
      // The renderer's port died with the previous core; give it a new one.
      if (coreStarts > 1 && window !== null) brokerTo(window);
    },
    // Main's copy of the status died with core: the tray shows the controls
    // as unavailable until the next core reports. Playback reads fail.
    onStopped: ({ crashLoop }) => {
      coreCrashes = Math.min(coreCrashes + 1, 20);
      // The core that held the microphone for a voice read is gone, and the
      // next one gives the microphone back to the intent: the read stops now
      // and keeps nothing (ADR 034).
      voiceRecorder?.abort();
      coreStatus.stopped(crashLoop);
      callContext.stopped(false);
      media.stop();
    },
  });

  function handleCoreMessage(message: CoreToMain): void {
    switch (message.type) {
      case "ready":
        log.info("core.ready", { pid: core.pid() });
        acknowledgeUpdate();
        void readShortcuts();
        return;
      case "open-privacy-settings":
        void shell.openExternal(privacyPanes[message.pane]).catch(logFailure("privacy-settings"));
        return;
      // The page an episode came from (ADR 023): core vouches for it, main
      // opens only http(s), in the default browser, never in the window.
      case "open-page":
        // The captures' runs and the flow lab (development only) open no browser.
        if (opensNoBrowser()) {
          log.info("open-page.skipped");
          return;
        }
        if (/^https?:\/\//.test(message.url)) {
          void shell.openExternal(message.url).catch(logFailure("open-page"));
        }
        return;
      case "reveal-folder":
        if (message.path.startsWith(`${paths.root}/`)) shell.showItemInFolder(message.path);
        return;
      // A file added to a conversation (ADR 024), from core's private copy.
      case "open-file":
        if (isOpenCopy(message.path)) {
          void shell.openPath(message.path).then((problem) => {
            if (problem !== "") log.warn("context.open-failed", {});
          });
        }
        return;
      case "pick-files":
        void pickContextFiles(locale, window).then(
          (picked) =>
            core.post({ type: "files-picked", requestId: message.requestId, paths: picked }),
          (error: unknown) => {
            logFailure("context.pick")(error);
            core.post({ type: "files-picked", requestId: message.requestId, paths: [] });
          },
        );
        return;
      case "read-clipboard":
        void readClipboard(join(paths.root, DATA_LAYOUT.contextStagingDir)).then(
          (content) => core.post({ type: "clipboard-read", requestId: message.requestId, content }),
          (error: unknown) => {
            logFailure("context.clipboard")(error);
            core.post({ type: "clipboard-read", requestId: message.requestId, content: null });
          },
        );
        return;
      case "idle-query":
        core.post(idleSnapshot());
        return;
      case "media-bytes":
      case "media-failed":
        media.receive(message);
        return;
      case "export-go":
        confirmations.receive(message);
        return;
      case "export-audio":
      case "export-text":
        void (
          message.type === "export-audio"
            ? exportEpisodeAudio(message, media, window, locale)
            : exportText(message, confirmations, window, locale)
        )
          .catch((error: unknown) => {
            logFailure("episodes.export")(error);
            return "failed" as const;
          })
          .then((outcome) =>
            core.post({ type: "exported", requestId: message.requestId, outcome }),
          );
        return;
      case "backup-save":
        if (uxBackupFile !== undefined) {
          core.post({
            type: "backup-save-picked",
            requestId: message.requestId,
            path: uxBackupFile,
          });
          return;
        }
        void askSavePath(window, {
          defaultPath: join(app.getPath("documents"), message.fileName),
          filters: [{ name: "Sondine", extensions: ["sondine"] }],
          message: m.backup_save_message({}, { locale }),
        }).then(
          (path) => core.post({ type: "backup-save-picked", requestId: message.requestId, path }),
          (error: unknown) => {
            logFailure("backup.save-panel")(error);
            core.post({ type: "backup-save-picked", requestId: message.requestId, path: null });
          },
        );
        return;
      // A restore is staged: Sondine opens again on it (the swap comes first at launch).
      case "backup-restart":
        log.info("backup.relaunch");
        // The captures' script opens the app again itself (no development server after a relaunch).
        if (uxBackupFile === undefined) app.relaunch();
        app.quit();
        return;
      case "pick-file":
        if (message.purpose === "backup" && uxBackupFile !== undefined) {
          core.post({ type: "file-picked", requestId: message.requestId, path: uxBackupFile });
          return;
        }
        void pickFile(message, locale, window).then(
          (path) => core.post({ type: "file-picked", requestId: message.requestId, path }),
          (error: unknown) => {
            logFailure("file.pick")(error);
            core.post({ type: "file-picked", requestId: message.requestId, path: null });
          },
        );
        return;
      case "voice-read-record":
        if (voiceRecorder === null) {
          core.post({
            type: "voice-read-ended",
            readId: message.readId,
            ok: false,
            message: "no recorder",
          });
        } else voiceRecorder.record(message.readId, message.path, message.maxMs);
        return;
      case "voice-read-stop":
        voiceRecorder?.stop(message.readId);
        return;
      case "network-query":
        core.post({ type: "network", network: updateAddon?.network() ?? "unknown" });
        return;
      case "install-update":
        beginUpdate(message);
        return;
      case "fatal":
        log.error("core.fatal", { message: message.message });
        return;
      case "shutdown-complete":
        return;
      case "dictation":
        dictation.apply(message.message);
        return;
      case "annotate":
        annotate.config({
          enabled: message.enabled,
          excludedBundleIds: message.excludedBundleIds,
          drawKey: message.drawKey,
        });
        return;
      case "annotate-heard":
        annotate.heard({ episodeId: message.episodeId, words: message.words });
        return;
      case "annotate-forget":
        annotate.forget(message.startUs);
        return;
    }
  }

  function refreshOwnPids(): void {
    const dictationPid = dictation.pid();
    const pids = ownProcessIds(
      helperInfo?.pid ?? null,
      dictationPid === null ? [] : [dictationPid],
    );
    if (sameIds(pids, reportedPids)) return;
    reportedPids = pids;
    core.post({ type: "exclude-pids", pids });
  }
  // Chromium spawns and reaps its service processes on its own schedule.
  setInterval(refreshOwnPids, 30_000).unref();
  app.on("child-process-gone", () => refreshOwnPids());
  // The anonymous statistics (ADR 042): core counts these only under the user's yes.
  app.on("browser-window-focus", () => {
    void core.client()?.usage.windowOpened().catch(logFailure("usage.window"));
  });
  app.on("render-process-gone", (_event, _contents, { reason }) => {
    if (reason === "clean-exit" || reason === "killed") return;
    void core
      .client()
      ?.usage.processCrashed({ process: "renderer" })
      .catch(logFailure("usage.renderer-crashed"));
  });

  function brokerTo(target: BrowserWindow): void {
    brokerPort(target, (port) => core.post({ type: "renderer-port", windowId: target.id }, [port]));
    log.info("port.brokered", { windowId: target.id });
  }

  ipcMain.on(PORT_REQUEST_CHANNEL, (event) => {
    const target = window !== null && !window.isDestroyed() ? window : null;
    const verdict = judgePortRequest(
      event.senderFrame === null ? null : frameIdentity(event.senderFrame),
      target === null ? null : frameIdentity(target.webContents.mainFrame),
      isAppUrl,
    );
    if (!verdict.ok || target === null) {
      log.warn("port.refused", { reason: verdict.ok ? "no-window" : verdict.reason });
      return;
    }
    brokerTo(target);
  });

  // « Ouvrir Sondine à l'ouverture de session »: only the app's own window asks.
  ipcMain.handle(APP_ICON_CHANNEL, (event, ref: unknown) => {
    const target = window !== null && !window.isDestroyed() ? window : null;
    const verdict = judgePortRequest(
      event.senderFrame === null ? null : frameIdentity(event.senderFrame),
      target === null ? null : frameIdentity(target.webContents.mainFrame),
      isAppUrl,
    );
    if (!verdict.ok) return null;
    const asked = iconTarget(ref);
    return asked === null ? null : appIcon(asked);
  });

  // « Ajouter une app… » in Settings ▸ Dictées: only the app's own window asks.
  ipcMain.handle(PICK_APP_CHANNEL, async (event) => {
    const target = window !== null && !window.isDestroyed() ? window : null;
    const verdict = judgePortRequest(
      event.senderFrame === null ? null : frameIdentity(event.senderFrame),
      target === null ? null : frameIdentity(target.webContents.mainFrame),
      isAppUrl,
    );
    if (!verdict.ok) {
      log.warn("pick-app.refused", { reason: verdict.reason });
      return null;
    }
    const picked = await pickApp(target, m.settings_dictation_pick_message({}, { locale }));
    log.info("pick-app.picked", { chosen: picked === null ? 0 : 1 });
    return picked;
  });

  // A paste on « Importés »: only the app's own window asks.
  ipcMain.handle(PASTED_FILES_CHANNEL, (event) => {
    const target = window !== null && !window.isDestroyed() ? window : null;
    const verdict = judgePortRequest(
      event.senderFrame === null ? null : frameIdentity(event.senderFrame),
      target === null ? null : frameIdentity(target.webContents.mainFrame),
      isAppUrl,
    );
    if (!verdict.ok) return [];
    return pastedFiles();
  });

  /** Whether an invoke comes from the window's own page. */
  function fromWindow(event: IpcMainInvokeEvent): boolean {
    const target = window !== null && !window.isDestroyed() ? window : null;
    return judgePortRequest(
      event.senderFrame === null ? null : frameIdentity(event.senderFrame),
      target === null ? null : frameIdentity(target.webContents.mainFrame),
      isAppUrl,
    ).ok;
  }

  const notificationPermission = loadNotificationPermission();
  // What macOS lets through, in the log of each launch (a refusal is otherwise silent until a call).
  void notificationPermission().then((permission) =>
    log.info("notifications.permission", { permission }),
  );
  ipcMain.handle(NOTIFICATION_PERMISSION_CHANNEL, (event) =>
    fromWindow(event) ? notificationPermission() : "unknown",
  );

  ipcMain.handle(NOTIFICATION_SETTINGS_CHANNEL, (event) => {
    if (!fromWindow(event)) return;
    void shell
      .openExternal(
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.sondine",
      )
      .catch(logFailure("notification-settings.open"));
  });

  ipcMain.handle(LANGUAGE_CHANNEL, (event, value: unknown) => {
    if (!fromWindow(event)) return;
    const changed = language.receive(value);
    if (changed === null) return;
    locale = changed;
    log.info("language.changed", { language: locale, chosen: language.chosen() ?? "none" });
    // What main says itself follows: the menus now, the menu bar and the
    // notch at once, the notifications from the next one.
    installMenu();
    updateTray();
  });

  // The window saved new keys (Settings ▸ Raccourcis): read them again from core.
  ipcMain.handle(SHORTCUTS_CHANGED_CHANNEL, (event) => {
    if (fromWindow(event)) void readShortcuts();
  });

  const tap = loadHaptic();
  ipcMain.handle(HAPTIC_CHANNEL, (event) => {
    if (fromWindow(event)) tap();
  });

  // Development only, left out of production builds: the notch lab.
  if (import.meta.env.DEV) {
    void import("./notch-lab").then(({ createNotchLab }) => {
      const lab = createNotchLab(
        {
          debug: join(app.getAppPath(), "../../native/.build/debug/sondine-notch"),
          release: notchTool(),
        },
        (view) => {
          if (window !== null && !window.isDestroyed())
            window.webContents.send(NOTCH_LAB_CHANGED_CHANNEL, view);
        },
      );
      stopNotchLab = () => lab.stop();
      ipcMain.handle(NOTCH_LAB_CHANNEL, async (event, command: unknown) => {
        if (!fromWindow(event)) return null;
        if (command === null) return lab.view();
        const { LabCommand } = await import("../shared/notch-lab");
        return lab.run(LabCommand.parse(command));
      });
    });
  }

  // Development only, left out of production builds: the flow lab (ADR 049).
  if (import.meta.env.DEV && flowLabRoot !== undefined) {
    const root = flowLabRoot;
    void import("./flow-lab/controller").then(({ createFlowLab, labPaths }) => {
      const [endpoint, key] = (process.env["SONDINE_DEV_CLOUD"] ?? "").split(" ");
      const lab = createFlowLab({
        paths: labPaths(root),
        migrationsDir: migrationsDirectory(),
        cloud: endpoint && key ? { endpoint, key } : null,
        label: process.env["SONDINE_FLOW_LAB_LABEL"]?.trim() || null,
        stop: async () => {
          helper.retire();
          voiceRecorder?.stopAll();
          await core.stop();
          await helper.stop();
        },
        start: () => {
          helper.start();
          core.startAgain();
        },
        client: () => core.client(),
        load: (path, storage) => {
          const shown = window !== null && !window.isDestroyed() ? window : null;
          if (shown === null) {
            openWindow(path);
            return;
          }
          // In the page itself: its storage, then a fresh load of the step's route.
          const script = [
            ...Object.entries(storage).map(([name, value]) =>
              value === null
                ? `localStorage.removeItem(${JSON.stringify(name)})`
                : `localStorage.setItem(${JSON.stringify(name)}, ${JSON.stringify(value)})`,
            ),
            `history.replaceState(null, "", ${JSON.stringify(`#${path}`)})`,
            "location.reload()",
          ].join(";");
          void shown.webContents.executeJavaScript(script).catch(logFailure("flow-lab.load"));
        },
        resize: (width, height) => window?.setSize(width, height, true),
        publish: (view) => {
          if (window !== null && !window.isDestroyed())
            window.webContents.send(FLOW_LAB_CHANGED_CHANNEL, view);
        },
      });
      ipcMain.handle(FLOW_LAB_CHANNEL, async (event, command: unknown) => {
        if (!fromWindow(event)) return null;
        if (command === null) return lab.view();
        const { LabCommand } = await import("../shared/flow-lab");
        return lab.run(LabCommand.parse(command));
      });
      void lab.resume();
    });
  }

  ipcMain.handle(LOGIN_ITEM_CHANNEL, (event, open: unknown) => {
    const target = window !== null && !window.isDestroyed() ? window : null;
    const verdict = judgePortRequest(
      event.senderFrame === null ? null : frameIdentity(event.senderFrame),
      target === null ? null : frameIdentity(target.webContents.mainFrame),
      isAppUrl,
    );
    if (!verdict.ok) {
      log.warn("login-item.refused", { reason: verdict.reason });
      return false;
    }
    if (typeof open === "boolean") {
      loginItem.set(open);
      log.info("login-item.set", { open: open ? 1 : 0, packaged: app.isPackaged ? 1 : 0 });
    }
    return loginItem.get();
  });

  /** This start follows an update: the shell that opened it hears that core runs. */
  function acknowledgeUpdate(): void {
    const name = ackFrom(process.argv);
    if (name === null || updateAcknowledged) return;
    updateAcknowledged = true;
    try {
      writeFileSync(join(app.getPath("temp"), name), "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      logFailure("updates.acknowledge")(error);
    }
  }

  /** The update being installed: this process ends with it (ADR 045). */
  let updating: {
    readonly version: string;
    readonly app: string;
    readonly relaunch: Relaunch;
  } | null = null;

  /** Core checked the app and nothing would be cut: Sondine stops, then starts again updated. */
  function beginUpdate(request: { readonly version: string; readonly app: string }): void {
    const reason = quitting
      ? "quitting"
      : installRefusal(request, {
          target: updateAddon === null ? null : updateApp.app,
          current: app.getVersion(),
          updatesDirectory: join(paths.root, DATA_LAYOUT.updatesDir),
        });
    if (reason !== null) {
      log.warn("updates.refused", { reason });
      core.post({ type: "update-failed", reason });
      return;
    }
    const open = window !== null && !window.isDestroyed() ? window : null;
    const { hash } = new URL(open?.webContents.getURL() ?? "about:blank");
    updating = {
      ...request,
      relaunch: {
        window: open === null ? "closed" : open.isFocused() ? "front" : "behind",
        path: open === null || hash === "" ? null : hash.slice(1),
      },
    };
    const options = { locale };
    // Before anything stops: whatever happens next, the app opens again.
    const started = startRelaunch(
      relaunchCommand(
        process.pid,
        updateApp.app ?? "",
        updating.relaunch,
        { directory: app.getPath("temp"), name: `sondine-update-${randomUUID()}` },
        {
          title: m.update_not_started_title({ version: request.version }, options),
          body: m.update_not_started_body({}, options),
          close: m.update_not_started_close({}, options),
          open: m.update_not_started_open({}, options),
          page: releasePage(request.version),
        },
      ),
    );
    if (!started) {
      updating = null;
      log.warn("updates.refused", { reason: "relaunch" });
      core.post({ type: "update-failed", reason: "relaunch" });
      return;
    }
    log.info("updates.begin", { version: request.version, window: updating.relaunch.window });
    app.quit();
  }

  /** Sondine's processes have stopped: the new app takes this one's place, if it is still it. */
  function finishUpdate({ version, app: next }: NonNullable<typeof updating>): void {
    if (updateApp.app === null) return;
    const signed = stillSigned(next);
    // Not replaced, the same version opens again, and says so.
    const failure = signed ? (updateAddon?.swap(next, updateApp.app) ?? -1) : -1;
    log.info("updates.swapped", { version, signed, errno: failure });
  }

  /**
   * Shows the window, on `path` (a conversation or a person) when given;
   * `behind`, without taking the place of the app in front (after an update).
   */
  function openWindow(path?: string, behind = false): void {
    // The Dock icon stays while Sondine stops: a click has no core to show.
    if (quitting) return;
    if (window !== null && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      app.focus({ steal: true });
      // The preload drops a page it does not know (NAVIGABLE_PATH): say so here.
      if (path !== undefined && !NAVIGABLE_PATH.test(path))
        log.warn("window.navigate-dropped", { path });
      if (path !== undefined) window.webContents.send(NAVIGATE_CHANNEL, path);
      return;
    }
    const opened = createMainWindow({
      url: `${devServerUrl ?? `${APP_ORIGIN}/index.html`}${path === undefined ? "" : `#${path}`}`,
      preload: preloadScript(),
      info: appInfo,
      behind,
      onClosed: () => {
        window = null;
        stopNotchLab();
        log.info("window.closed");
        // Its renderer process exits shortly after.
        setTimeout(refreshOwnPids, 2_000).unref();
      },
    });
    window = opened;
    if (!app.isPackaged) {
      opened.webContents.on("console-message", (event) =>
        log.info("renderer.console", { level: event.level, message: event.message.slice(0, 500) }),
      );
    }
    opened.webContents.once("did-finish-load", () => refreshOwnPids());
    // The first playback starts Chromium's audio service: exclude it from the tap now.
    refreshPidsOnPlayback(opened.webContents, refreshOwnPids);
    if (!behind) app.focus({ steal: true });
    log.info("window.opened", { id: opened.id });
  }

  app.on("second-instance", () => openWindow());
  const frontApp: FrontApp = {
    isActive: () => app.isActive(),
    onActive: (listener) => {
      app.on("did-become-active", listener);
      return () => app.off("did-become-active", listener);
    },
  };
  // Opening Sondine while it runs (Dock, Finder, Spotlight, `open`); in the
  // background (`open -g`, or a login that opens it twice), nothing shows.
  app.on("activate", () =>
    whenInFront(frontApp, (inFront) => {
      log.info("app.activate", { inFront });
      if (inFront) openWindow();
    }),
  );
  forwardPowerEvents(
    (message) => core.post(message),
    () => app.quit(),
  );

  app.on("will-quit", () => globalShortcut.unregisterAll());

  let readyToQuit = false;
  app.on("before-quit", (event) => {
    if (readyToQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void shutdown().finally(() => {
      readyToQuit = true;
      if (updating !== null) {
        try {
          finishUpdate(updating);
        } catch (error) {
          logFailure("updates.finish")(error);
        }
        // The shell waits for this process: it must go, whatever holds the quit.
        setTimeout(() => app.exit(0), 5_000);
      }
      app.quit();
    });
  });

  async function shutdown(): Promise<void> {
    log.info("main.shutdown");
    // Core asks the helper to commit and stop; it must not be restarted meanwhile.
    helper.retire();
    voiceRecorder?.stopAll();
    const notchStopped = notch.stop();
    // Destroying skips "close": the size and place are kept here (an update's relaunch too).
    if (window !== null) keepWindowState(window);
    const dictationStopped = dictation.stop();
    // The call's annotation gets its last revision, its words and core's adoption before core
    // stops (ADR 065), within a bound; past it, the helper finishes on its own and core adopts
    // its last revision at the next start. Nothing after waits for it again.
    const annotateTaken = annotate.stopWithin(ANNOTATE_QUIT_WAIT_MS);
    window?.destroy();
    if (!(await annotateTaken)) log.info("main.annotate-left-finishing");
    await core.stop();
    await helper.stop();
    await notchStopped;
    await dictationStopped;
    await removeSharedFiles();
    tray.destroy();
    log.info("main.shutdown-complete");
  }

  // A previous run's shared files, if it could not remove them.
  void removeSharedFiles();

  process.once("SIGTERM", () => app.quit());
  process.once("SIGINT", () => app.quit());

  // A sandboxed helper that cannot reach the data directory exits at once:
  // leave it stopped (capture unavailable) instead of restarting it forever.
  if (reachable) helper.start();
  else
    log.warn("helper.not-started", {
      reason: "the sandboxed helper cannot reach the data directory",
    });
  const updated = relaunchFrom(process.argv);
  if (updated !== null) {
    log.info("updates.relaunched", {
      window: updated.window,
      openAtLogin: loginItem.get(),
    });
    if (updated.window !== "closed") {
      openWindow(updated.path ?? undefined, updated.window === "behind");
    }
    return;
  }
  if (app.isPackaged) {
    const { wasOpenedAtLogin } = app.getLoginItemSettings();
    launchReason(frontApp, wasOpenedAtLogin || openedByLoginwindow(), (reason) => {
      log.info("app.launched", { reason });
      if (reason === "person") openWindow();
    });
    return;
  }
  // Development opens the window at launch (SONDINE_OPEN_WINDOW=0 keeps it
  // closed); SONDINE_SMOKE=1 opens and closes it on a timer instead.
  if (process.env.SONDINE_SMOKE === "1") {
    runWindowSmoke({
      open: openWindow,
      close: () => window?.close(),
      log: (event) => log.info(event),
    });
  } else if (process.env.SONDINE_OPEN_WINDOW !== "0") {
    // SONDINE_OPEN_PATH=/notch-lab opens it on a page.
    openWindow(process.env.SONDINE_OPEN_PATH);
  }
}

// SQLite needs room to open its WAL, the spool 64 KB/s per track: below
// this, the data volume counts as full.
const LOW_DISK_BYTES = 16 * 1024 * 1024;

function dataDiskFull(path: string): boolean {
  try {
    const volume = statfsSync(path);
    return volume.bavail * volume.bsize < LOW_DISK_BYTES;
  } catch {
    return false;
  }
}

/**
 * The open panel core asks for (`models.pick`, `imports.pick`), limited to
 * the file's extensions; a sheet on the window when one is open. Opening a
 * file the user chose also lets Sondine read it in Downloads or Documents
 * without another prompt.
 */
async function pickFile(
  request: Extract<CoreToMain, { type: "pick-file" }>,
  locale: Language,
  window: BrowserWindow | null,
): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openFile"],
    message:
      request.purpose === "model"
        ? m.model_pick_message({ name: request.label }, { locale })
        : request.purpose === "backup"
          ? m.backup_pick_message({}, { locale })
          : m.imports_pick_message({}, { locale }),
    filters: [{ name: request.label, extensions: request.extensions }],
    defaultPath: app.getPath("downloads"),
  };
  app.focus({ steal: true });
  const parent = window !== null && !window.isDestroyed() && window.isVisible() ? window : null;
  const result =
    parent === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(parent, options);
  log.info("file.picked", { purpose: request.purpose, chosen: result.canceled ? 0 : 1 });
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

/** « Choisir des fichiers… » for a conversation's context: any files, up to 20. */
async function pickContextFiles(locale: Language, window: BrowserWindow | null): Promise<string[]> {
  const options: OpenDialogOptions = {
    properties: ["openFile", "multiSelections"],
    message: m.context_pick_message({}, { locale }),
  };
  app.focus({ steal: true });
  const parent = window !== null && !window.isDestroyed() && window.isVisible() ? window : null;
  const result =
    parent === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(parent, options);
  log.info("context.picked", { chosen: result.canceled ? 0 : result.filePaths.length });
  return result.canceled ? [] : result.filePaths.slice(0, 20);
}

function logFailure(event: string) {
  return (error: unknown) =>
    log.warn(event, { message: error instanceof Error ? error.message : String(error) });
}

// At quit, how long the call's annotation may take to finish its last revision
// and be taken by core (ADR 065): the helper's 20 s for its words and its
// finish, and a margin. Only a quit during a call with an annotation waits.
const ANNOTATE_QUIT_WAIT_MS = 25_000;
