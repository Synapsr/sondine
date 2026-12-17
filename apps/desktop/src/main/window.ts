import { join } from "node:path";
import { app, BrowserWindow, nativeTheme, screen } from "electron";
import { APP_INFO_ARGUMENT, type AppInfo } from "../shared/bridge";
import { MIN_WINDOW, readWindowState, windowPlacement, writeWindowState } from "./window-bounds";

export interface MainWindowOptions {
  readonly url: string;
  readonly preload: string;
  readonly info: AppInfo;
  /** Shown without taking the place of the app in front (after an update, ADR 045). */
  readonly behind: boolean;
  readonly onClosed: () => void;
}

/** Where the window's size and place are kept: Chromium's profile, never the data or a backup. */
const statePath = () => join(app.getPath("userData"), "window-state.json");

/**
 * Sondine's window (Gleap's form has its own, feedback-window.ts). It is
 * created on demand and destroyed on close, so the renderer process exists
 * only while it is open (ADR 003).
 */
export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  // As the user left it while it still fits a screen, else sized for the
  // screen under the pointer (window-bounds.ts).
  const placement = windowPlacement(
    readWindowState(statePath()),
    screen.getAllDisplays(),
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
  );
  const window = new BrowserWindow({
    ...placement.bounds,
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    show: false,
    title:
      app.isPackaged || process.env.SONDINE_LAB_LABEL === undefined
        ? "Sondine"
        : `Sondine · ${process.env.SONDINE_LAB_LABEL}`,
    // No title bar (ADR 037): the traffic lights sit over the sidebar, and the
    // window's own top edges are its drag areas (`app-region: drag`).
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    // The sidebar's ground (neutral-2), so the first frame does not flash.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1e" : "#fbfbfb",
    webPreferences: {
      preload: options.preload,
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
      spellcheck: false,
      devTools: !app.isPackaged,
      additionalArguments: [`${APP_INFO_ARGUMENT}${JSON.stringify(options.info)}`],
    },
  });
  window.once("ready-to-show", () => {
    if (placement.maximized) window.maximize();
    if (options.behind) {
      // Full screen would take a Space of its own, in front: behind, it stays a window.
      window.showInactive();
      return;
    }
    window.show();
    if (placement.fullScreen) window.setFullScreen(true);
  });
  // Closed by the user; a quit destroys it instead, and keeps it first (index.ts).
  window.on("close", () => keepWindowState(window));
  window.once("closed", options.onClosed);
  void window.loadURL(options.url);
  return window;
}

/** Keeps the window's size, place, and whether it is maximized or full screen, for the next opening. */
export function keepWindowState(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  writeWindowState(statePath(), {
    bounds: window.getNormalBounds(),
    maximized: window.isMaximized(),
    fullScreen: window.isFullScreen(),
  });
}
