import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { discussionKeys, followEpisodes, forgetDiscussions } from "./discussion-copies";

// What the window holds of discussions (ADR 027): their answers and the
// excerpts Sondine wrote for them. Invented words.

const keys = {
  chat: { watch: { key: () => ["chat", "watch"] }, excerpt: { key: () => ["chat", "excerpt"] } },
};
const excerptKey = ["chat", "excerpt", { input: { discussionId: 1, episodeId: 7 } }];
const said = { found: true, detail: { segments: [{ text: "Le processeur de paiement." }] } };

describe("a discussion's copies in the window", () => {
  it("forgets an excerpt with the answers, even one a card still shows", async () => {
    const client = new QueryClient();
    const observer = new QueryObserver(client, {
      queryKey: excerptKey,
      queryFn: async () => said,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(client.getQueryData(excerptKey)).toEqual(said));
    client.setQueryData(["chat", "watch", { input: { discussionId: 1 } }], { messages: [] });
    forgetDiscussions(client, discussionKeys(keys));
    expect(client.getQueryData(excerptKey)).toBeUndefined();
    expect(client.getQueryData(["chat", "watch", { input: { discussionId: 1 } }])).toBeUndefined();
    unsubscribe();
  });

  it("reads an excerpt again whenever the episodes are (a voice named, a sentence corrected)", async () => {
    const client = new QueryClient();
    let reads = 0;
    const observer = new QueryObserver(client, {
      queryKey: excerptKey,
      queryFn: async () => {
        reads += 1;
        return said;
      },
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    const stop = followEpisodes(client, { episodes: ["episodes"], excerpt: ["chat", "excerpt"] });
    await vi.waitFor(() => expect(reads).toBe(1));
    client.setQueryData(["episodes", "get", { input: { episodeId: 7 } }], {});
    await client.invalidateQueries({ queryKey: ["episodes"] });
    await vi.waitFor(() => expect(reads).toBe(2));
    // Other queries leave it alone.
    await client.invalidateQueries({ queryKey: ["people"] });
    expect(reads).toBe(2);
    stop();
    unsubscribe();
  });
});
