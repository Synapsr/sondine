import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { orpc } from "../../core/orpc";
import { usePlayer } from "../player/player-provider";
import { followDictationRevision, forgetDictations } from "../dictations/dictations-follow";
import { forgetDeleted } from "./forget-deleted";
import { discussionCopies } from "../chat/discussion-follow";

/**
 * Something was deleted, here or from the menu bar (`Status.deletions`): the
 * window forgets what it holds of it. Cached transcripts go, lists refetch,
 * and the player stops if its recording no longer exists, or reloads without
 * what it buffered when a passage of it went, before playing any more of it.
 */
export function useFollowDeletions(): void {
  const player = usePlayer();
  const queryClient = useQueryClient();
  const status = useQuery({
    ...orpc.status.watch.experimental_liveOptions({ retry: true }),
    select: (data) => data.deletions,
  });
  const deletions = status.data;
  const seen = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (deletions === undefined) return;
    const previous = seen.current;
    seen.current = deletions;
    if (previous === undefined || previous === deletions) return;
    forgetDeleted(queryClient, {
      removed: [
        orpc.episodes.get.key(),
        // The sentence being said may hold what was just deleted.
        orpc.live.partial.key(),
        // So may a discussion's answers: core erased those that read Sondine (ADR 027).
        ...discussionCopies(),
      ],
      // The journal's lines and commitments, even on a screen open on them.
      reset: [orpc.journal.key()],
      refetched: [
        orpc.episodes.key(),
        orpc.search.key(),
        orpc.people.key(),
        orpc.dictation.historyApps.key(),
      ],
    });
    // The dictations' history shows nothing deleted, nor lets it be copied (ADR 056).
    forgetDictations(queryClient, orpc.dictation.history.key());
    // Gone, it stops; shorter (a passage deleted), it drops its buffer.
    void player.revalidate();
  }, [deletions, player, queryClient]);
}

/**
 * Near-live text was published (`Status.live.revision`), « Garder les 2
 * dernières minutes » kept a moment (`Status.kept`, from the menu bar too),
 * or tags changed, from the phone too (`Status.changes`, ADR 039):
 * the episodes and searches on screen read them again now, rather than at
 * their next refresh.
 */
export function useFollowEpisodeChanges(): void {
  const queryClient = useQueryClient();
  const status = useQuery({
    ...orpc.status.watch.experimental_liveOptions({ retry: true }),
    select: (data) => `${data.live.revision}:${data.kept}:${data.changes}`,
  });
  const revision = status.data;
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (revision === undefined) return;
    const previous = seen.current;
    seen.current = revision;
    if (previous === undefined || previous === revision) return;
    void queryClient.invalidateQueries({ queryKey: orpc.episodes.key() });
    // With the sentences just written: the one being said goes on after them.
    void queryClient.invalidateQueries({ queryKey: orpc.live.partial.key() });
    void queryClient.invalidateQueries({ queryKey: orpc.search.key() });
    void queryClient.invalidateQueries({ queryKey: orpc.tags.key() });
    // A voice named on the phone renames the journal's lines.
    void queryClient.invalidateQueries({ queryKey: orpc.journal.key() });
  }, [revision, queryClient]);
}

/**
 * A dictation was kept, transcribed or changed (`Status.dictations`, grown by
 * core after the pass or publication that did it, ADR 056): the history reads
 * again, every page loaded, and so do the apps the sidebar's « Dictées » and
 * the filter read. Nothing is asked of core while nothing is dictated.
 */
export function useFollowDictations(): void {
  const queryClient = useQueryClient();
  const status = useQuery({
    ...orpc.status.watch.experimental_liveOptions({ retry: true }),
    select: (data) => String(data.dictations),
  });
  const count = status.data;
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (count === undefined) return;
    const previous = seen.current;
    seen.current = count;
    followDictationRevision(queryClient, orpc.dictation.history.key(), previous, count);
    followDictationRevision(queryClient, orpc.dictation.historyApps.key(), previous, count);
  }, [count, queryClient]);
}
