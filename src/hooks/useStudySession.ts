import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { fsrs, Rating, State } from "ts-fsrs";
import type { Grade, IPreview } from "ts-fsrs";
import { db } from "@/lib/db";
import type { ICard, ICardState, Rating as DBRating } from "@/lib/db";
import { useAuthStore } from "@/store";
import { syncAll } from "@/lib/sync";
import { getAllDescendantDeckIds } from "@/utils";

export type EmptyReason = "no_cards" | "no_due" | null;
export type StudyMode = "scheduled" | "practice";

type QueuedCard = {
  card: ICard;
  state: ICardState;
};

type RatingPreview = {
  [key in 1 | 2 | 3 | 4]: string;
};

function formatInterval(due: Date, now: Date): string {
  const diffMs = due.getTime() - now.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 1) return "< 1 day";
  if (diffDays === 1) return "1 day";

  return `${diffDays} days`;
}

function stateOrder(state: number): number {
  if (state === State.Learning || state === State.Relearning) return 0;
  if (state === State.Review) return 1;
  return 2;
}

function shuffle<T>(items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

function interleaveDecks(
  buckets: Map<string, QueuedCard[]>,
  totalLimit: number,
): QueuedCard[] {
  const queues = [...buckets.values()].filter((b) => b.length > 0);
  const result: QueuedCard[] = [];

  let i = 0;

  while (result.length < totalLimit) {
    let advanced = false;

    for (let qi = 0; qi < queues.length; qi++) {
      const idx = (i + qi) % queues.length;
      const queue = queues[idx];

      if (queue.length > 0) {
        result.push(queue.shift()!);
        advanced = true;

        if (result.length >= totalLimit) break;
      }
    }

    if (!advanced) break;
    i = (i + 1) % queues.length;
  }

  return result;
}

// Mixes `extra` evenly through `base`, so new cards show up alongside
// reviews instead of only after all of them.
function spreadInto<T>(base: T[], extra: T[]): T[] {
  const total = base.length + extra.length;
  const result: T[] = [];
  let bi = 0;
  let ei = 0;

  for (let k = 0; k < total; k++) {
    const extraDue = ((ei + 0.5) * total) / extra.length <= k + 1;
    if (ei < extra.length && (bi >= base.length || extraDue)) {
      result.push(extra[ei++]);
    } else {
      result.push(base[bi++]);
    }
  }

  return result;
}

export const useStudySession = (
  deckId: string,
  mode: StudyMode = "scheduled",
) => {
  const startedAt = useRef(new Date());
  const cardShownAt = useRef(new Date());
  const sessionSaved = useRef(false);
  const answering = useRef(false);
  const saveSessionRef = useRef<() => Promise<void>>(() => Promise.resolve());
  // Paused time is left out of both the card and the session timings.
  const pausedAt = useRef<number | null>(null);
  const sessionPausedMs = useRef(0);
  const cardPausedMs = useRef(0);

  const setPaused = useCallback((paused: boolean) => {
    if (paused) {
      if (pausedAt.current === null) pausedAt.current = Date.now();
      return;
    }
    if (pausedAt.current === null) return;
    const ms = Date.now() - pausedAt.current;
    sessionPausedMs.current += ms;
    cardPausedMs.current += ms;
    pausedAt.current = null;
  }, []);

  const ongoingPauseMs = (now: number) =>
    pausedAt.current === null ? 0 : now - pausedAt.current;

  const getElapsedMs = useCallback(() => {
    const now = Date.now();
    return (
      now -
      startedAt.current.getTime() -
      sessionPausedMs.current -
      ongoingPauseMs(now)
    );
  }, []);

  const cardActiveMs = (now: Date) =>
    now.getTime() -
    cardShownAt.current.getTime() -
    cardPausedMs.current -
    ongoingPauseMs(now.getTime());

  const advanceCard = () => {
    cardShownAt.current = new Date();
    cardPausedMs.current = 0;
    if (pausedAt.current !== null) {
      // Still paused: bank the pause so far for the session, then restart
      // the pause clock for the new card.
      const now = Date.now();
      sessionPausedMs.current += now - pausedAt.current;
      pausedAt.current = now;
    }
  };

  const f = useMemo(() => fsrs(), []);
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id ?? null);

  const [queue, setQueue] = useState<QueuedCard[]>([]);
  const [index, setIndex] = useState(0);
  const [answeredCount, setAnsweredCount] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  const [dailyGoal, setDailyGoal] = useState(0);
  const [emptyReason, setEmptyReason] = useState<EmptyReason>(null);

  useEffect(() => {
    if (!deckId) return;

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    async function load() {
      const deckIds = await getAllDescendantDeckIds(deckId);

      const deckRecords = await db.decks
        .where("id")
        .anyOf(deckIds)
        .filter((d) => d.deleted_at === null)
        .toArray();

      // daily_goal is the number of NEW cards a deck introduces per day.
      // Due learning and review cards are never capped: skipping them would
      // let them pile up and break the FSRS schedule.
      const newLimitMap = new Map(deckRecords.map((d) => [d.id, d.daily_goal]));

      const allCards = await db.cards
        .where("deck_id")
        .anyOf(deckIds)
        .filter((c) => c.deleted_at === null)
        .toArray();

      const cardIds = allCards.map((c) => c.id);
      const cardMap = new Map(allCards.map((c) => [c.id, c]));

      const allStates = await db.card_state
        .where("card_id")
        .anyOf(cardIds)
        .toArray();

      const states =
        mode === "practice"
          ? allStates
          : allStates.filter((s) => new Date(s.due) <= todayEnd);

      const toQueued = (state: ICardState): QueuedCard | null => {
        const card = cardMap.get(state.card_id);
        return card ? { card, state } : null;
      };

      if (mode === "practice") {
        const practice = states
          .map(toQueued)
          .filter((q): q is QueuedCard => q !== null);
        shuffle(practice);

        setQueue(practice);
        setDailyGoal(newLimitMap.get(deckId) ?? 0);
        if (allCards.length === 0) setEmptyReason("no_cards");
        setIsLoaded(true);
        return;
      }

      // New cards each deck already started today (first scheduled review
      // today), so re-entering a deck does not hand out a fresh quota.
      const scheduledLogs = await db.revlog
        .where("card_id")
        .anyOf(cardIds)
        .filter((r) => r.review_type !== "practice")
        .toArray();

      const firstReviewAt = new Map<string, string>();
      for (const log of scheduledLogs) {
        const prev = firstReviewAt.get(log.card_id);
        if (!prev || log.reviewed_at < prev) {
          firstReviewAt.set(log.card_id, log.reviewed_at);
        }
      }

      const startedToday = new Map<string, number>();
      for (const [cardId, at] of firstReviewAt) {
        if (new Date(at) < todayStart) continue;
        const did = cardMap.get(cardId)?.deck_id;
        if (did) startedToday.set(did, (startedToday.get(did) ?? 0) + 1);
      }

      const learning: QueuedCard[] = [];
      const reviewBuckets = new Map<string, QueuedCard[]>();
      const newBuckets = new Map<string, QueuedCard[]>();

      for (const did of deckIds) {
        reviewBuckets.set(did, []);
        newBuckets.set(did, []);
      }

      for (const state of states) {
        const item = toQueued(state);
        if (!item) continue;

        const tier = stateOrder(state.state);
        if (tier === 0) learning.push(item);
        else if (tier === 1) reviewBuckets.get(item.card.deck_id)?.push(item);
        else newBuckets.get(item.card.deck_id)?.push(item);
      }

      learning.sort((a, b) => a.state.due.localeCompare(b.state.due));

      for (const bucket of reviewBuckets.values()) shuffle(bucket);

      for (const [did, bucket] of newBuckets) {
        // New cards keep the order they were added in.
        bucket.sort((a, b) =>
          a.card.created_at.localeCompare(b.card.created_at),
        );

        // The root deck's limit is applied to all subdecks combined below.
        if (did === deckId) continue;
        const left = Math.max(
          0,
          (newLimitMap.get(did) ?? 9999) - (startedToday.get(did) ?? 0),
        );
        bucket.splice(left);
      }

      let startedInTree = 0;
      for (const n of startedToday.values()) startedInTree += n;
      const rootNewLeft = Math.max(
        0,
        (newLimitMap.get(deckId) ?? 9999) - startedInTree,
      );

      const reviews = interleaveDecks(reviewBuckets, Infinity);
      const fresh = interleaveDecks(newBuckets, rootNewLeft);
      const queued = [...learning, ...spreadInto(reviews, fresh)];

      setQueue(queued);
      setDailyGoal(newLimitMap.get(deckId) ?? 0);
      if (allCards.length === 0) setEmptyReason("no_cards");
      else if (queued.length === 0) setEmptyReason("no_due");
      setIsLoaded(true);
    }

    load().catch(console.error);
  }, [deckId, mode]);

  const currentItem = queue[index] ?? null;

  const previewIntervals = useMemo((): RatingPreview | null => {
    if (!currentItem || mode === "practice") return null;

    const now = new Date();

    const fsrsCard = {
      due: new Date(currentItem.state.due),
      stability: currentItem.state.stability,
      difficulty: currentItem.state.difficulty,
      elapsed_days: 0,
      scheduled_days: 0,
      reps: currentItem.state.reps,
      lapses: currentItem.state.lapses,
      learning_steps: currentItem.state.learning_steps ?? 0,
      state: currentItem.state.state as State,
      last_review: currentItem.state.last_review
        ? new Date(currentItem.state.last_review)
        : undefined,
    };

    const scheduling: IPreview = f.repeat(fsrsCard, now);

    return {
      1: formatInterval(scheduling[Rating.Again].card.due, now),
      2: formatInterval(scheduling[Rating.Hard].card.due, now),
      3: formatInterval(scheduling[Rating.Good].card.due, now),
      4: formatInterval(scheduling[Rating.Easy].card.due, now),
    };
  }, [currentItem, f, mode]);

  const answerCard = useCallback(
    async (rating: 1 | 2 | 3 | 4) => {
      if (!currentItem || !userId || answering.current) return;
      answering.current = true;

      try {
        const now = new Date();

        if (mode === "practice") {
          await db.revlog.add({
            id: crypto.randomUUID(),
            card_id: currentItem.card.id,
            user_id: userId,
            rating: rating as DBRating,
            scheduled_days: 0,
            elapsed_days: 0,
            review_time_ms: cardActiveMs(now),
            reviewed_at: now.toISOString(),
            review_type: "practice",
            pending_sync: 1,
          });

          setAnsweredCount((n) => n + 1);
          setIndex((i) => i + 1);
          advanceCard();
          return;
        }

        const grade = rating as Grade;

        const fsrsCard = {
          due: new Date(currentItem.state.due),
          stability: currentItem.state.stability,
          difficulty: currentItem.state.difficulty,
          elapsed_days: 0,
          scheduled_days: 0,
          reps: currentItem.state.reps,
          lapses: currentItem.state.lapses,
          learning_steps: currentItem.state.learning_steps ?? 0,
          state: currentItem.state.state as State,
          last_review: currentItem.state.last_review
            ? new Date(currentItem.state.last_review)
            : undefined,
        };

        const result = f.next(fsrsCard, now, grade);
        const { card: nextCard, log } = result;

        await db.card_state.update(currentItem.state.id, {
          stability: nextCard.stability,
          difficulty: nextCard.difficulty,
          due: nextCard.due.toISOString(),
          last_review: now.toISOString(),
          state: nextCard.state,
          reps: nextCard.reps,
          lapses: nextCard.lapses,
          learning_steps: nextCard.learning_steps,
          updated_at: now.toISOString(),
          pending_sync: 1,
        });

        const elapsedMs = cardActiveMs(now);

        await db.revlog.add({
          id: crypto.randomUUID(),
          card_id: currentItem.card.id,
          user_id: userId,
          rating: rating as DBRating,
          scheduled_days: log.scheduled_days,
          elapsed_days: log.elapsed_days,
          review_time_ms: elapsedMs,
          reviewed_at: now.toISOString(),
          review_type: "scheduled",
          pending_sync: 1,
        });

        setAnsweredCount((n) => n + 1);
        setIndex((i) => i + 1);
        advanceCard();
      } finally {
        answering.current = false;
      }
    },
    [currentItem, f, mode, userId],
  );

  const saveSession = useCallback(async () => {
    if (sessionSaved.current || answeredCount === 0 || !userId) {
      return;
    }
    sessionSaved.current = true;

    if (mode === "practice") {
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["statistics"] });
      syncAll(userId).catch(console.error);
      return;
    }

    const now = new Date();

    await db.session_log.add({
      id: crypto.randomUUID(),
      deck_id: deckId,
      user_id: userId,
      started_at: startedAt.current.toISOString(),
      ended_at: now.toISOString(),
      cards_reviewed: answeredCount,
      time_elapsed_ms: getElapsedMs(),
      pending_sync: 1,
    });

    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["statistics"] });

    const uid = useAuthStore.getState().user?.id;
    if (uid) syncAll(uid).catch(console.error);
  }, [deckId, answeredCount, mode, queryClient, userId, getElapsedMs]);

  saveSessionRef.current = saveSession;

  useEffect(() => {
    return () => {
      saveSessionRef.current().catch(console.error);
    };
  }, []);

  const isDone = isLoaded && index >= queue.length;

  return {
    currentCard: currentItem?.card ?? null,
    currentState: currentItem?.state ?? null,
    remainingCount: Math.max(0, queue.length - index),
    answeredCount,
    isDone,
    emptyReason,
    isLoaded,
    previewIntervals,
    dailyGoal,
    getElapsedMs,
    setPaused,
    answerCard,
    saveSession,
    mode,
  };
};
