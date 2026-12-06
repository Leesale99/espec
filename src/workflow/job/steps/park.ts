/**
 * Parks: the plain deadline park a checkpoint with nothing to wait for takes,
 * and the retryable `needs_human` park that names the retry key a `/retry` wakes.
 */
import type { Context } from "@earendil-works/chord/context";

import {
  PARK_MS,
  draftJob,
  oneLine,
  parkedWork,
  retryKeys,
  type JobRuntime,
  type JobState,
  type JobWork,
  type RunningJob,
} from "../state.ts";

export async function park(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  checkpoint: JobState,
): Promise<void> {
  await runtime.commit(
    () => ({
      status: "sleeping",
      until: runtime.now() + PARK_MS,
      checkpoint,
    }),
    context,
  );
}

export async function parkNeedsHuman(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
  reason: string,
): Promise<void> {
  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    draft.phase = "needs_human";
    draft.reason = oneLine(reason);
    const keys = retryKeys(draft);
    return {
      status: "sleeping",
      // A retry park waits on a key, so it carries no deadline: pi-durable may not
      // expire the gate under the human. A job with no attempt yet lists no key and
      // keeps the deadline, because a sleep needs something to wait for.
      ...(keys.length === 0 ? { until: runtime.now() + PARK_MS } : { signals: keys }),
      checkpoint: { phase: "needs_human", work: parkedWork(work) },
    };
  }, context);
}
