import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { orpc } from "../../core/orpc";
import { discussionKeys, followEpisodes } from "./discussion-copies";

/** Every copy the window holds of discussions: their answers and their excerpts. */
export const discussionCopies = () => discussionKeys(orpc);

/** The excerpts read again whenever the episodes are (discussion-copies.ts). */
export function useExcerptsFollowEpisodes(): void {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      followEpisodes(queryClient, {
        episodes: orpc.episodes.key(),
        excerpt: orpc.chat.excerpt.key(),
      }),
    [queryClient],
  );
}
