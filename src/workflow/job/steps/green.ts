/**
 * The `green` phase steps: start the `espec.green` child task, decide its
 * outcome, then capture the candidate with no `restrictTo` (it may touch
 * anything) and move the job to `proving`.
 */
import { join, resolve } from "node:path";

import type { Context } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";

import { ERROR_CODES, EspecError } from "../../../domain/errors.ts";
import type { Attempt, Plan } from "../../../domain/models.ts";
import {
  buildGreenPrompt,
  loadPrompt,
  parseModel,
  type PromptContext,
} from "../../../execution/agent/index.ts";
import { capture } from "../../../git/capture.ts";
import { type GreenStageResult } from "../../../operations/green.ts";
import { PlanDoc } from "../../../runtime/store/index.ts";
import { runtimeConfig, workflowRuntime } from "../runtime.ts";
import { GreenStageTask, type GreenStageInput } from "../stages/green.ts";
import {
  draftJob,
  readJob,
  requiredIndex,
  type JobRuntime,
  type JobWork,
  type RunningJob,
} from "../state.ts";
import { parkNeedsHuman } from "./park.ts";

export async function startGreen(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const runtimeState = workflowRuntime();
  const config = runtimeConfig();
  const job = await readJob(runtime, task.id, context);
  const plan = await runtime.snapshot(PlanDoc, job.planId, context);
  if (plan === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `plan ${job.planId} disappeared`);
  }

  const attemptIndex = job.attempts.length;
  const greenOrdinal = job.attempts.filter((attempt) => attempt.stage === "green").length + 1;
  const stageDir = join(runtimeState.projectDir, ".espec", "work", job.jobId, `green-${greenOrdinal}`);
  const promptContext: PromptContext = {
    planId: job.planId,
    rev: job.rev,
    goal: (plan as unknown as Plan).goal,
    body: (plan as unknown as Plan).body,
    baselineOid: job.baselineOid,
    specPaths: config.specPaths,
  };
  const greenPrompt = buildGreenPrompt(
    loadPrompt(runtimeState.projectDir, config.prompts.green),
    promptContext,
    stageDir,
  );
  const input: GreenStageInput = {
    baselineOid: job.baselineOid,
    projectDir: runtimeState.projectDir,
    stageDir,
    specPaths: [...config.specPaths],
    greenPrompt,
    model: parseModel(config.model),
  };

  await runtime.commit(async (tx) => {
    const created = await tx.createTask(GreenStageTask, input, {
      ownership: { kind: "task", taskId: task.id },
    });
    const draft = await draftJob(tx, task.id);
    const attempt: Attempt = {
      taskId: String(created),
      stage: "green",
      dir: `.espec/work/${job.jobId}/green-${greenOrdinal}`,
    };
    draft.attempts.push(attempt);
    draft.phase = "green";
    return {
      status: "waiting",
      checkpoint: {
        phase: "green",
        work: { step: "decide", attemptIndex, stageTaskId: created as number, specCommitOid: work.specCommitOid },
      },
      on: [created],
      policy: "allSettled",
    };
  }, context);
}

export async function decideGreen(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const attemptIndex = requiredIndex(work);
  const stageTaskId = work.stageTaskId;
  if (stageTaskId === undefined) {
    throw new Error("espec.job green decide step has no stage task");
  }

  const outcomes = await runtime.outcomes([stageTaskId as TaskId<GreenStageResult>], context);
  const outcome = outcomes[0];
  if (outcome === undefined) {
    throw new Error("espec.job lost the GREEN stage outcome");
  }

  if (outcome.status !== "completed") {
    const reason =
      outcome.status === "failed"
        ? outcome.error.message
        : outcome.status === "aborted"
          ? "GREEN stage was aborted"
          : outcome.status === "faulted"
            ? outcome.error.message
            : outcome.reason;
    await parkNeedsHuman(task, runtime, context, work, `GREEN stage ${outcome.status}: ${reason}`);
    return;
  }

  const job = await readJob(runtime, task.id, context);
  const attempt = job.attempts[attemptIndex];
  if (attempt === undefined) {
    await parkNeedsHuman(task, runtime, context, work, "GREEN stage has no attempt to capture");
    return;
  }

  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    const target = draft.attempts[attemptIndex];
    if (target === undefined) throw new Error("espec.job attempt disappeared before capture");
    // MVP.md §7: persisted before capture so recovery can reproduce commit metadata.
    if (target.captureAt === undefined) target.captureAt = new Date().toISOString();
    draft.phase = "green";
    return {
      status: "running",
      checkpoint: {
        phase: "green",
        work: { step: "capture", attemptIndex, specCommitOid: work.specCommitOid },
      },
    };
  }, context);
}

export async function captureGreen(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const attemptIndex = requiredIndex(work);
  const job = await readJob(runtime, task.id, context);
  const attempt = job.attempts[attemptIndex];
  if (attempt === undefined) {
    throw new Error("espec.job green capture step has no attempt");
  }

  if (attempt.captureAt === undefined) {
    await runtime.commit(
      async (tx) => {
        const draft = await draftJob(tx, task.id);
        const target = draft.attempts[attemptIndex];
        if (target !== undefined && target.captureAt === undefined) {
          target.captureAt = new Date().toISOString();
        }
        return {
          status: "running",
          checkpoint: {
            phase: "green",
            work: { step: "capture", attemptIndex, specCommitOid: work.specCommitOid },
          },
        };
      },
      context,
    );
    return;
  }

  const runtimeState = workflowRuntime();
  const hooks = runtimeState.hooks;
  if (hooks?.beforeCapture !== undefined) {
    await hooks.beforeCapture(
      { projectDir: runtimeState.projectDir, job, attempt },
      runtime.signal,
    );
  }

  let oid: string;
  try {
    // No `restrictTo`: the candidate may touch anything (MVP.md §2, §7).
    const captured = await capture(
      resolve(runtimeState.projectDir, attempt.dir),
      {
        baselineOid: job.baselineOid,
        taskId: attempt.taskId,
        captureAt: attempt.captureAt,
        message: `espec capture ${attempt.taskId}`,
      },
      { repo: runtimeState.projectDir },
    );
    oid = captured.oid;
  } catch (error) {
    if (runtime.signal.aborted) throw error;
    const reason =
      error instanceof EspecError
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    await parkNeedsHuman(task, runtime, context, work, reason);
    return;
  }

  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    const target = draft.attempts[attemptIndex];
    if (target === undefined) throw new Error("espec.job attempt disappeared after capture");
    target.capturedOid = oid;
    draft.phase = "proving";
    draft.reason = undefined;
    return {
      status: "running",
      checkpoint: {
        phase: "proving",
        work: { step: "prove", attemptIndex, specCommitOid: work.specCommitOid },
      },
    };
  }, context);
}
