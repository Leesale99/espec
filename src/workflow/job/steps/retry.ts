/**
 * The `needs_human` handler: a retryable park waits on the last attempt's
 * single-use retry key; a wake either re-runs a stage or refuses the payload and
 * spends the decision on a time-only park.
 */
import type { Context } from "@earendil-works/chord/context";

import type { Job } from "../../../domain/models.ts";
import { stageRetry, type StageRetryPayload } from "../../signals.ts";
import {
  PARK_MS,
  draftJob,
  oneLine,
  readJob,
  type JobRuntime,
  type JobWork,
  type RunningJob,
} from "../state.ts";
import { park } from "./park.ts";

/** What a delivered retry payload asks for, or why it is refused. */
export type RetryDecision =
  | { readonly kind: "retry-red" }
  | { readonly kind: "retry-green"; readonly specCommitOid: string }
  | { readonly kind: "reject"; readonly reason: string };

/**
 * Validate a retry payload against the job. `/retry` validates too; this is the
 * second gate, so a hand-rolled signal cannot move a job where the loop cannot
 * carry it (a GREEN retry with no approved spec, or one before any GREEN ran).
 */
export function decideRetry(payload: StageRetryPayload, job: Job, work: JobWork): RetryDecision {
  const stage: unknown = payload.stage;
  if (stage !== "red" && stage !== "green") {
    return { kind: "reject", reason: `retry rejected: unknown stage ${JSON.stringify(stage)}` };
  }
  if (stage === "red") return { kind: "retry-red" };
  if (!job.attempts.some((attempt) => attempt.stage === "green")) {
    return { kind: "reject", reason: "retry rejected: no GREEN attempt to retry" };
  }
  const specCommitOid = work.specCommitOid;
  if (specCommitOid === undefined) {
    return { kind: "reject", reason: "retry rejected: no approved spec" };
  }
  return { kind: "retry-green", specCommitOid };
}

/**
 * A refused retry is a human problem, parked on time only. The wake consumed the
 * retry key, so the decision is spent: the checkpoint drops `attemptIndex`, and a
 * later time wake (the key still holds its value) takes the plain park instead of
 * replaying it. `/abort` is the remaining exit.
 */
export async function rejectRetry(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  reason: string,
): Promise<void> {
  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    draft.phase = "needs_human";
    draft.reason = oneLine(reason);
    return {
      status: "sleeping",
      until: runtime.now() + PARK_MS,
      checkpoint: { phase: "needs_human", work: { step: "parked" } },
    };
  }, context);
}

/**
 * The `needs_human` handler. A retryable park sleeps on the retry key named by the
 * last attempt; the wake either re-runs a stage or refuses and spends the decision.
 * A park with no attempt index has nothing to retry (or already decided), and stays
 * the plain time-only park it always was.
 */
export async function retryOrPark(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork | undefined,
): Promise<void> {
  const job = await readJob(runtime, task.id, context);
  const lastAttempt = job.attempts.at(-1);
  if (work === undefined || work.attemptIndex === undefined || lastAttempt === undefined) {
    await park(task, runtime, context, task.state.checkpoint);
    return;
  }

  const state = await runtime.readSignal(stageRetry, lastAttempt.taskId, context);
  if (state === undefined) {
    // Nothing woke us: wait again on the same, still unconsumed key, with no
    // deadline, so the key can never be expired by the wait itself.
    await runtime.commit(
      () => ({
        status: "sleeping",
        signals: [stageRetry.key(lastAttempt.taskId)],
        checkpoint: { phase: "needs_human", work },
      }),
      context,
    );
    return;
  }
  if (state.kind === "expired") {
    // The park's deadline came first; an expired key cannot be waited on again
    // (`checkSleep` throws), so this sleep lists none and only time wakes it.
    await runtime.commit(
      () => ({
        status: "sleeping",
        until: runtime.now() + PARK_MS,
        checkpoint: { phase: "needs_human", work },
      }),
      context,
    );
    return;
  }

  const decision = decideRetry(state.value, job, work);
  if (decision.kind === "reject") {
    await rejectRetry(task, runtime, context, decision.reason);
    return;
  }

  const note = typeof state.value.note === "string" && state.value.note.length > 0 ? state.value.note : undefined;
  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    draft.reason = undefined;
    draft.note = note === undefined ? undefined : oneLine(note);
    // The index the new attempt will occupy: attempts are add-only.
    const attemptIndex = draft.attempts.length;
    if (decision.kind === "retry-red") {
      draft.phase = "red";
      return {
        status: "running",
        checkpoint: { phase: "red", work: { step: "start", attemptIndex } },
      };
    }
    draft.phase = "green";
    return {
      status: "running",
      checkpoint: {
        phase: "green",
        work: { step: "start", attemptIndex, specCommitOid: decision.specCommitOid },
      },
    };
  }, context);
}
