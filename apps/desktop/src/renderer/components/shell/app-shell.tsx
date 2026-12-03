import { largeTransition, smallTransition, useTheme } from "@sondine/ui";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { Outlet, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useShortcut } from "../../shortcuts/shortcuts-provider";
import { PlayerBar, PlayerKeys } from "../player/player-bar";
import { usePlayerShown } from "../player/player-place";
import { focusSearchField } from "../search/search-field";
import { AgentPanelProvider, useAgentPanel } from "../chat/agent-panel-state";
import { ChatPanel } from "../chat/chat-panel";
import { PANEL_OVER_SCREEN } from "../chat/panel-size";
import { RestoredNote } from "../backup/restored-note";
import { orpc } from "../../core/orpc";
import { useMediaQuery } from "../../lib/media-query";
import { useImportDrop } from "../imports/import-actions";
import { VocabularyDialogHost } from "../vocabulary/vocabulary-dialog";
import { m } from "../../paraglide/messages.js";
import { AppSidebar } from "./app-sidebar";
import { CommandMenu } from "./command-menu";
import { WindowBar } from "./window-bar";
import { useEditCommands } from "./edit-commands";
import {
  useFollowDeletions,
  useFollowDictations,
  useFollowEpisodeChanges,
} from "./follow-deletions";
import { ListeningBanner } from "./listening-banner";
import { SCREEN_OVERLAY_ID } from "./screen";

// The window once the first run is done: the sidebar (with search and
// « Demander »), a banner when audio is not stored, the screen, and the
// player at the screen's foot on a page where listening is the point, or
// anywhere while something plays (player-place-rule.ts). ⌘K opens Search
// with its field focused from anywhere; ⌘J the agent panel, beside the
// screen; ⇧⌘P the command palette; ⌘Z and ⇧⌘Z undo and redo the user's
// edits.

export function AppShell() {
  // The agent's note (ADR 027, amended 2026-12-03): the dot on « Demander », and where ⌘J opens.
  const proactive = useQuery(
    orpc.chat.proactive.experimental_liveOptions({ input: {}, retry: true }),
  );
  return (
    <AgentPanelProvider note={proactive.data?.note ?? null}>
      <ShellLayout />
    </AgentPanelProvider>
  );
}

function ShellLayout() {
  const agent = useAgentPanel();
  // Over the screen in a window too narrow for both (ADR 052), not only once the sidebar is compact.
  const panelOver = useMediaQuery(PANEL_OVER_SCREEN);
  const reduceMotion = useReducedMotion() === true;
  const drop = useImportDrop();
  const { toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  useFollowDeletions();
  useFollowEpisodeChanges();
  useFollowDictations();
  useEditCommands();
  useMainNavigation();
  useShortcut("theme.toggle", toggleTheme);
  useShortcut("palette.open", () => setPaletteOpen((open) => !open));
  useShortcut("search.open", () => {
    void navigate({ to: "/search", search: (previous) => previous }).then(focusSearchField);
  });
  useShortcut("agent.open", agent.toggle);

  return (
    // The window's ground is the sidebar's; the screen sits on it in a rounded card (ADR 037),
    // concentric with the window: its corner (about 17 pt) less the 8 pt between them.
    // The top band (window buttons, back and forward, listening) is the title bar.
    <div className="relative flex h-dvh flex-col bg-neutral-2 text-cte-text" {...drop.handlers}>
      <RestoredNote />
      <WindowBar />
      {/* Relative: the agent panel lies over the screen within this row, below the title bar. */}
      <div className="relative flex min-h-0 flex-1">
        <AppSidebar />
        {/* The screen, and under it on the window's ground the player, as wide as the screen
            (Téo, 2026-12-03): it is not part of the page. */}
        <div className="mb-xs me-xs flex min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden corner-xs bg-cte-canvas ring-[1px] ring-neutral-4">
            <ListeningBanner />
            {/* Hints laid over the screen, at its edges (the calendar's swipe). */}
            <div
              id={SCREEN_OVERLAY_ID}
              className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
            />
            <main id="main" className="min-h-0 flex-1 overflow-y-auto p-l">
              <Outlet />
            </main>
          </div>
          {/* Below the screen, not over it: the end of a screen never hides under the player. */}
          <PlayerFoot />
        </div>
        {/* The agent panel sits beside the screen, over it in a window too narrow for both; it is not modal.
            It comes in quickly from the right, pushing the screen to the left, and goes the same way
            (Téo, 2026-12-01); over the screen it slides; under reduced motion it only fades. */}
        <AnimatePresence initial={false}>
          {agent.open ? (
            <motion.div
              key="agent-panel"
              // Flex, so the panel stretches to the row's full height as it does beside the screen.
              className={
                panelOver
                  ? "absolute inset-y-zero end-zero z-10 flex"
                  : "flex shrink-0 justify-end overflow-hidden"
              }
              initial={
                reduceMotion ? { opacity: 0 } : panelOver ? { x: "100%" } : { width: 0, opacity: 0 }
              }
              animate={
                reduceMotion ? { opacity: 1 } : panelOver ? { x: 0 } : { width: "auto", opacity: 1 }
              }
              exit={
                reduceMotion ? { opacity: 0 } : panelOver ? { x: "100%" } : { width: 0, opacity: 0 }
              }
              transition={smallTransition}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) agent.close();
              }}
            >
              <ChatPanel />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      {drop.dragging ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-s z-20 flex items-center justify-center corner-l bg-cte-canvas/80 outline-2 outline-dashed outline-neutral-6"
        >
          <span className="font-medium text-body-m">{m.imports_drop()}</span>
        </div>
      ) : null}
      <CommandMenu open={paletteOpen} onOpenChange={setPaletteOpen} />
      <VocabularyDialogHost />
    </div>
  );
}

/**
 * The player under the screen when it is useful (player-place-rule.ts), on
 * the window's ground and as wide as the screen: it comes up quickly from the
 * bottom, pushing the screen up, as the agent panel comes from the right, and
 * goes back down the same way (Téo, 2026-12-03). Under reduced motion it only
 * fades.
 */
function PlayerFoot() {
  const shown = usePlayerShown();
  const reduceMotion = useReducedMotion() === true;
  return (
    <>
      <PlayerKeys enabled={shown} />
      <AnimatePresence initial={false}>
        {shown ? (
          <motion.div
            key="player"
            className="shrink-0 overflow-hidden"
            // Height and opacity only, at a drawer's pace: the screen gives way smoothly.
            initial={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={largeTransition}
          >
            <PlayerBar />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}

/** A conversation or a person the menu bar opens (ADR 025): main sends the page. */
function useMainNavigation(): void {
  const router = useRouter();
  useEffect(
    () => window.sondine.onNavigate((path) => void router.navigate({ href: path })),
    [router],
  );
}
