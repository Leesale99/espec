/**
 * The `proving` step (`MVP.md` §8): run PROVE against the captured candidate and
 * the approved spec commit, persist the `Proof`, then either sleep on the promote
 * request keyed by its derived id or park retryable.
 */
import { resolve } from "node:path";

import type { Context } from "@earendil-works/chord/context";

import { CHECK_TIMEOUT_MS } from "../../../config.ts";
import { runProve, writeProof } from "../../../operations/prove.ts";
import { promoteRequest } from "../../signals.ts";
import { runtimeConfig, workflowRuntime } from "../runtime.ts";
import {
  draftJob,
  greenAttemptCount,
  oneLine,
  parkedWork,
  proofIdFor,
  readJob,
  requiredIndex,
  retryKeys,
  type JobRuntime,
  type JobState,
  type JobWork,
  type RunningJob,
} from "../state.ts";
import { parkNeedsHuman } from "./park.ts";

export async function proveJob(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const attemptIndex = requiredIndex(work);
  const job = await readJob(runtime, task.id, context);
  const attempt = job.attempts[attemptIndex];
  if (attempt === undefined) {
    await parkNeedsHuman(task, runtime, context, work, "proving step has no attempt");
    return;
  }
  if (attempt.capturedOid === undefined || work.specCommitOid === undefined) {
    await parkNeedsHuman(
      task,
      runtime,
      context,
      work,
      "proving step has no captured candidate or approved spec commit",
    );
    return;
  }

  const runtimeState = workflowRuntime();
  const config = runtimeConfig();
  // Deterministic from the checkpoint: never a clock, never a random id.
  const greenOrdinal = greenAttemptCount(job, attemptIndex + 1);
  const proofId = proofIdFor(job);
  const workDir = resolve(runtimeState.projectDir, ".espec", "work", job.jobId, `prove-${greenOrdinal}`);
  const logDir = resolve(runtimeState.projectDir, ".espec", "logs", `prove-${proofId}`);

  const result = await runProve({
    projectDir: runtimeState.projectDir,
    jobId: job.jobId,
    proofId,
    workDir,
    logDir,
    candidateOid: attempt.capturedOid,
    specCommitOid: work.specCommitOid,
    baselineOid: job.baselineOid,
    specPaths: config.specPaths,
    checks: config.checks.prove,
    signal: runtime.signal,
    timeoutMs: config.timeouts?.checks ?? CHECK_TIMEOUT_MS,
  });

  const passed = result.proof.verdict === "passed";
  // The Proof is persisted for both verdicts (MVP.md §8); only this file writes the phase.
  // A passed proof sleeps on the promote request keyed by the proof it just wrote:
  // an early `/promote` is kept and wakes that sleep at once.
  const checkpoint: JobState = passed
    ? { phase: "proved", work: { step: "promote", attemptIndex, specCommitOid: work.specCommitOid, proofId } }
    : // The approved spec commit survives the park, so `/retry green` re-runs GREEN
      // against it instead of re-deriving one from a later RED attempt.
      { phase: "needs_human", work: parkedWork(work) };

  await runtime.commit(async (tx) => {
    await writeProof(tx, result.proof);
    const draft = await draftJob(tx, task.id);
    draft.phase = passed ? "proved" : "needs_human";
    draft.reason = passed ? undefined : oneLine(result.reason ?? "PROVE failed");
    if (passed) draft.note = undefined;
    return {
      status: "sleeping",
      // A failed PROVE parks retryable; a passed one waits for its promote request.
      // Signal-carrying parks carry no deadline: pi-durable expires every listed
      // key once an `until` wins, and an expired key can never be waited on again.
      signals: passed ? [promoteRequest.key(proofId)] : retryKeys(draft),
      checkpoint,
    };
  }, context);
}
