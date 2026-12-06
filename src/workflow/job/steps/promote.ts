/**
 * The `proved` step: sleep on the promote request, then validate it against the
 * persisted `Proof` and move the branch. Any refusal is a human problem.
 */
import type { Context } from "@earendil-works/chord/context";

import { EspecError } from "../../../domain/errors.ts";
import type { Proof } from "../../../domain/models.ts";
import { validateAndPromote } from "../../../operations/promote.ts";
import { ProofDoc } from "../../../runtime/store/index.ts";
import { promoteRequest } from "../../signals.ts";
import { PARK_MS, draftJob, readJob, type JobRuntime, type JobWork, type RunningJob } from "../state.ts";
import { runtimeConfig, workflowRuntime } from "../runtime.ts";
import { parkNeedsHuman } from "./park.ts";

/**
 * Sleep on the promote request, then validate it against the persisted `Proof` and
 * move the branch. Any refusal is a human problem: `needs_human` with one reason
 * line and a sleep that waits on nothing, so the same signal cannot be replayed.
 */
export async function promoteProved(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
  proofId: string,
): Promise<void> {
  const state = await runtime.readSignal(promoteRequest, proofId, context);
  if (state === undefined) {
    // Nothing woke us: wait again on the same, still unconsumed key, with no
    // deadline, so the key can never be expired by the wait itself.
    await runtime.commit(
      () => ({
        status: "sleeping",
        signals: [promoteRequest.key(proofId)],
        checkpoint: { phase: "proved", work },
      }),
      context,
    );
    return;
  }
  if (state.kind === "expired") {
    // The wait's deadline came first (a parked phase re-parks); an expired key
    // cannot be waited on again, so this sleep lists none.
    await runtime.commit(
      () => ({
        status: "sleeping",
        until: runtime.now() + PARK_MS,
        checkpoint: { phase: "proved", work },
      }),
      context,
    );
    return;
  }

  const job = await readJob(runtime, task.id, context);
  const proof = (await runtime.snapshot(ProofDoc, job.jobId, context)) as unknown as Proof | undefined;

  let promoted: string;
  try {
    promoted = (
      await validateAndPromote({
        proof,
        request: { proofId, candidateOid: state.value.candidateOid },
        branch: runtimeConfig().branch,
        repo: workflowRuntime().projectDir,
      })
    ).promoted;
  } catch (error) {
    if (!(error instanceof EspecError)) throw error;
    await parkNeedsHuman(
      task,
      runtime,
      context,
      work,
      `${error.code}: ${error.message}; recovery: /retry green or /abort`,
    );
    return;
  }

  const hooks = workflowRuntime().hooks;
  if (hooks?.afterPromote !== undefined) {
    await hooks.afterPromote(
      { projectDir: workflowRuntime().projectDir, job, candidateOid: promoted },
      runtime.signal,
    );
  }

  // The branch moved: the phase write and the terminal transition share one commit.
  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    draft.phase = "done";
    draft.note = undefined;
    return { status: "terminal", outcome: { status: "completed", result: null } };
  }, context);
}
