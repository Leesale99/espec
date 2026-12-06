/**
 * The spec gate (`MVP.md` §2): wait on the spec-approval signal, match the
 * approved OID against the captured spec commit, then remember it on the
 * checkpoint and move to `green`. The approval subject is never re-derived.
 */
import type { Context } from "@earendil-works/chord/context";

import { specApproval } from "../../signals.ts";
import {
  PARK_MS,
  draftJob,
  oneLine,
  parkedWork,
  readJob,
  requiredIndex,
  type JobRuntime,
  type JobWork,
  type RunningJob,
} from "../state.ts";
import { parkNeedsHuman } from "./park.ts";

export async function gate(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const attemptIndex = requiredIndex(work);
  const job = await readJob(runtime, task.id, context);
  const attempt = job.attempts[attemptIndex];
  if (attempt === undefined) {
    await parkNeedsHuman(task, runtime, context, work, "spec gate has no attempt");
    return;
  }

  const state = await runtime.readSignal(specApproval, attempt.taskId, context);
  if (state === undefined) {
    // Nothing woke us: wait again on the same, still unconsumed key. No deadline:
    // a human gate must stay open, and an `until` would expire the key with it.
    await runtime.commit(
      () => ({
        status: "sleeping",
        signals: [specApproval.key(attempt.taskId)],
        checkpoint: { phase: "awaiting_spec", work },
      }),
      context,
    );
    return;
  }
  if (state.kind === "expired") {
    // A legacy deadline expired the key (an expired key cannot be waited on again), so
    // this park lists none and only time wakes it.
    await runtime.commit(async (tx) => {
      const draft = await draftJob(tx, task.id);
      draft.phase = "needs_human";
      draft.reason = oneLine("spec approval window expired");
      return {
        status: "sleeping",
        until: runtime.now() + PARK_MS,
        checkpoint: { phase: "needs_human", work: parkedWork(work) },
      };
    }, context);
    return;
  }

  if (state.value.specCommitOid !== attempt.capturedOid) {
    await parkNeedsHuman(
      task,
      runtime,
      context,
      work,
      `spec approval mismatch: approved ${state.value.specCommitOid}, captured ${attempt.capturedOid ?? "(none)"}; recovery: /retry red`,
    );
    return;
  }

  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    draft.phase = "green";
    draft.reason = undefined;
    draft.note = undefined;
    return {
      status: "running",
      checkpoint: {
        phase: "green",
        work: {
          step: "start",
          attemptIndex: job.attempts.length,
          specCommitOid: attempt.capturedOid,
        },
      },
    };
  }, context);
}
