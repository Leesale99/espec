/**
 * The `needs-human` park: the sleep a human resumes, its round-scoped signal keys, and the commit that parks.
 *
 * Why: a park is the one state a job can hold indefinitely, and its exits are typed signals, so both the sleep and
 * the keys it listens on are one concern the supervisor can share with nothing else. Round-scoped keys are the
 * subtle part: a signal memo that already woke a sleep is consumed and cannot be slept on again, so every re-park
 * listens one round further out, and the controller derives both exits' keys from the same receipt: a retry on
 * `retryKey()` and a human intervention on `humanKey()`, the park's own key.
 *
 * Depends on: pi-durable's task DSL, the state barrel's vocabulary, and the supervisor's input/checkpoint/result
 * types. Consumers: the JobTask's park sites and its `needs-human` phase.
 */
import type { NextTaskState, TaskRuntime } from "@earendil-works/pi-durable";
import {
  HumanIntervention,
  JobDoc,
  RetryRequest,
  attemptSignalKey,
  planSignalKey,
  type JobDocValue,
} from "../state/index.ts";
import type { JobCheckpoint, JobInput, JobResult } from "./job.ts";

/** The runtime the supervisor is handed, named here so the park helpers can take it. */
type JobRuntime = TaskRuntime<JobInput, JobCheckpoint, JobResult, object>;

/** The invocation context, derived from the not-re-exported `Context` type pi-durable passes through. */
type JobContext = Parameters<JobRuntime["commit"]>[1];

/**
 * The key the `round`-th needs-human park listens on for a human intervention. The first park uses the plan key;
 * later parks must use attempt-scoped keys because a signal memo that already woke a sleep is consumed and cannot be
 * slept on again (pi-durable's `checkSleep` refuses it). The gates themselves stay plan-keyed because each is visited
 * once per job; a retry that re-enters a gate must switch that gate to an attempt-scoped key (later change).
 * The controller's `intervene` verb derives the same key from the JobDoc receipt, so both sides share one rule.
 */
export function humanKey(planId: string, round: number): string {
  return round === 0 ? planSignalKey(planId) : attemptSignalKey(planId, round);
}

/**
 * The attempt-scoped key a retry delivered while the job is parked at `round` listens on. It is one round ahead of
 * the human key so a retry wake and a later human intervention never share a memo; the controller derives the same
 * key from the receipt's `round`.
 */
export function retryKey(planId: string, round: number): string {
  return attemptSignalKey(planId, round + 1);
}

/** The sleeping state of a needs-human park, for a given round. Both exits wake the same committed sleep. */
export function needsHumanSleep(planId: string, round: number): NextTaskState<JobCheckpoint, JobResult> {
  return {
    status: "sleeping",
    checkpoint: { phase: "needs-human", round },
    signals: [
      HumanIntervention.key(humanKey(planId, round)),
      RetryRequest.key(retryKey(planId, round)),
    ],
  };
}

/**
 * Park the job in `needs-human` in one commit. The cause of a park is evidence the supervisor joined (a gate
 * decision, a child's journaled outcome); only a park that also receipts the decision passes `receipt`, which runs in
 * the same commit so the receipt and the park are one durable fact.
 */
export async function parkForHuman(
  runtime: JobRuntime,
  planId: string,
  round: number,
  context: JobContext,
  receipt?: (job: JobDocValue) => void,
): Promise<void> {
  await runtime.commit(async (tx) => {
    const job = await tx.doc(JobDoc, planId, { planId });
    job.phase = "needs-human";
    receipt?.(job);
    return needsHumanSleep(planId, round);
  }, context);
}
