import type {
  InsertionPlanItem,
  QueueSnapshot,
  RecommendationCandidate,
} from './types';

export interface SchedulePlanInput {
  snapshot: QueueSnapshot;
  interval: number;
  /**
   * Maximum number of upcoming recommendation slots to maintain ahead of
   * `currentIndex` (small-batch dynamic insertion, default 2).
   */
  lookaheadSlots?: number;
}

export interface PlannedSlot {
  /**
   * Index in the *current* queue (accounting for previously planned insertions
   * in the same batch when applied sequentially in ascending order).
   */
  insertAtIndex: number;
}

/**
 * Pure scheduling algorithm for Smart Shuffle.
 *
 * Example (interval = 3):
 *   Original queue: [A(cur), D, B, F, C, E]
 *   Original run from cur: A (1), D (2), B (3) -> insert R1 at index 3
 *   Result: [A, D, B, R1, F, C, E]
 *   Next original run: F (1), C (2), E (3) -> insert R2 at index 7
 *   Result: [A, D, B, R1, F, C, E, R2]
 *
 * Respects existing extension-inserted items and user manual edits:
 * - Never overwrites or moves existing tracks.
 * - Counts consecutive non-recommended (original) tracks and only plans
 *   new recommendation slots where the interval has been reached without
 *   an existing recommended track.
 * - Caps total upcoming recommendations within `lookaheadSlots` so we
 *   insert dynamically in small batches rather than flooding the queue.
 */
export function computeUpcomingInsertionSlots(
  input: SchedulePlanInput
): PlannedSlot[] {
  const { snapshot, interval } = input;
  const lookaheadSlots = Math.max(1, input.lookaheadSlots ?? 2);
  const safeInterval = Math.max(1, Math.round(interval));

  if (snapshot.isGenerating) return [];
  if (snapshot.items.length === 0) return [];
  if (snapshot.currentIndex < 0 || snapshot.currentIndex >= snapshot.items.length) {
    return [];
  }

  const slots: PlannedSlot[] = [];

  // Count how many extension-inserted tracks are already queued ahead of currentIndex
  let existingUpcomingRecs = 0;
  for (let i = snapshot.currentIndex + 1; i < snapshot.items.length; i++) {
    if (snapshot.items[i]?.isExtensionInserted) {
      existingUpcomingRecs++;
    }
  }
  if (existingUpcomingRecs >= lookaheadSlots) {
    return [];
  }

  // Walk from currentIndex forward, tracking consecutive original tracks.
  // We start counting from currentIndex (if current track is original, it counts as #1).
  let consecutiveOriginals = 0;
  let totalPlannedOrExistingRecs = existingUpcomingRecs;
  let cumulativeShift = 0;

  // Also check if tracks immediately before currentIndex were already part of an
  // unbroken original run since the last recommended track, so skipping/advancing
  // preserves cadence cleanly.
  if (!snapshot.items[snapshot.currentIndex]?.isExtensionInserted) {
    let lookback = 0;
    for (let j = snapshot.currentIndex - 1; j >= 0 && lookback < safeInterval - 1; j--) {
      if (snapshot.items[j]?.isExtensionInserted) {
        break;
      }
      lookback++;
    }
    consecutiveOriginals = lookback;
  }

  for (let i = snapshot.currentIndex; i < snapshot.items.length; i++) {
    if (totalPlannedOrExistingRecs >= lookaheadSlots) break;

    const item = snapshot.items[i]!;
    if (item.isExtensionInserted) {
      consecutiveOriginals = 0;
      continue;
    }

    consecutiveOriginals++;

    if (consecutiveOriginals >= safeInterval) {
      const nextItem = snapshot.items[i + 1];
      if (nextItem?.isExtensionInserted) {
        // There is already a recommended track right here; don't double-insert!
        consecutiveOriginals = 0;
        continue;
      }

      // Schedule insertion immediately after index `i` (shifted by earlier insertions in this batch)
      slots.push({ insertAtIndex: i + 1 + cumulativeShift });
      cumulativeShift++;
      totalPlannedOrExistingRecs++;
      consecutiveOriginals = 0;
    }
  }

  return slots;
}

/**
 * Pairs planned insertion slots with eligible candidates, guaranteeing zero
 * duplicate videoIds within the batch.
 */
export function bindCandidatesToSlots(
  slots: PlannedSlot[],
  candidates: RecommendationCandidate[]
): InsertionPlanItem[] {
  const plan: InsertionPlanItem[] = [];
  const used = new Set<string>();
  let candIdx = 0;

  for (const slot of slots) {
    while (candIdx < candidates.length && used.has(candidates[candIdx]!.videoId)) {
      candIdx++;
    }
    if (candIdx >= candidates.length) break;
    const candidate = candidates[candIdx]!;
    used.add(candidate.videoId);
    candIdx++;
    plan.push({
      insertAtIndex: slot.insertAtIndex,
      candidate,
    });
  }

  return plan;
}

/**
 * Returns the indices of all unplayed (`index > currentIndex`) extension-inserted
 * tracks in DESCENDING order so calling `REMOVE_ITEM` sequentially removes only
 * extension-inserted upcoming tracks without shifting earlier indices.
 */
export function computeRemovableInsertedIndices(
  snapshot: QueueSnapshot
): number[] {
  if (snapshot.items.length === 0) return [];
  const floorIndex = Math.max(-1, snapshot.currentIndex);
  const indices: number[] = [];

  for (let i = snapshot.items.length - 1; i > floorIndex; i--) {
    const item = snapshot.items[i];
    if (item?.isExtensionInserted) {
      indices.push(item.index);
    }
  }

  return indices;
}
