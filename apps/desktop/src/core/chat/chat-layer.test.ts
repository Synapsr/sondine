import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CoreConfigShape } from "../config";
import { chatProviders } from "./chat-layer";
import { makeChatKeys, type ChatKeysService } from "./chat-keys";

// The sweep of the real `tmpdir()/app.sondine.confined`, watched: a
// test's detection or start must never reach it (only the core's start
// does, through `aiProviders`).
const realSweep = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@sondine/engines", async (original) => {
  const actual = await original<typeof import("@sondine/engines")>();
  return {
    ...actual,
    // Counted, never run: even a wrong test leaves the real folder alone.
    sweepConfinedFolders: () => {
      realSweep.calls += 1;
      return 0;
    },
  };
});

// What chat-layer hands the discussions' service (ADR 063): Claude confined,
// its detection and sessions given the MCP endpoint's port and holding it
// until their process exited.

describe("« Demander »'s providers", () => {
  it("confine Claude with the endpoint's port, held while its CLI runs", async () => {
    const root = mkdtempSync(join(tmpdir(), "sondine-chat-layer-"));
    try {
      const keys = makeChatKeys(true);
      keys.setEndpoint("http://127.0.0.1:4321/mcp");
      let holds = 0;
      const counted: ChatKeysService = {
        ...keys,
        holdEndpoint: () => {
          holds += 1;
          return keys.holdEndpoint();
        },
      };
      const config = {
        updates: { blocked: null, testFeed: null },
        devFakeCodex: null,
      } as unknown as CoreConfigShape;
      const chat = chatProviders(config, counted, root, {
        sweep: () => undefined,
        claude: {
          // A CLI that leaves at once: detection fails, after its confined start.
          locate: async () => ({
            executable: "/usr/bin/true",
            env: { PATH: "/usr/bin:/bin", HOME: root },
          }),
          confine: {
            refresh: async () => null,
            readToken: async () => null,
            parent: join(root, "runs"),
          },
        },
      });
      expect(chat.confined).toBe(true);
      const [claude] = chat.providers;
      expect(claude?.id).toBe("claude");
      const status = await claude!.detect();
      expect(status.state).toBe("failed");
      // The detection's process was given the port, and gave it back once it exited.
      expect(holds).toBe(1);
      expect(keys.endpointHolds()).toBe(0);
      // Its detection swept nothing: the real folder of confined runs untouched.
      expect(realSweep.calls).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
