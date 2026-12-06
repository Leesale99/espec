/**
 * The `red` phase steps: start the `espec.red` child task, decide its outcome,
 * then capture the attempt with `restrictTo: specPaths` and sleep on the spec
 * approval signal keyed by the attempt's task id.
 */
import { join, resolve } from "node:path";

import type { Context } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";

import { ERROR_CODES, EspecError } from "../../../domain/errors.ts";
import type { Attempt, Plan } from "../../../domain/models.ts";
import {
  buildRedPrompt,
  loadPrompt,
  parseModel,
  type PromptContext,
} from "../../../execution/agent/index.ts";
import { capture } from "../../../git/capture.ts";
import { type RedStageResult } from "../../../operations/red.ts";
import { PlanDoc } from "../../../runtime/store/index.ts";
import { specApproval } from "../../signals.ts";
import { runtimeConfig, workflowRuntime } from "../runtime.ts";
import { RedStageTask, type RedStageInput } from "../stages/red.ts";
import {
  draftJob,
  readJob,
  requiredIndex,
  type JobRuntime,
  type JobWork,
  type RunningJob,
} from "../state.ts";
import { parkNeedsHuman } from "./park.ts";

export async function startRed(task: RunningJob, runtime: JobRuntime, context: Context): Promise<void> {
  const runtimeState = workflowRuntime();
  const config = runtimeConfig();
  const job = await readJob(runtime, task.id, context);
  const plan = await runtime.snapshot(PlanDoc, job.planId, context);
  if (plan === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `plan ${job.planId} disappeared`);
  }

  const attemptIndex = job.attempts.length;
  // The directory ordinal counts RED attempts, as GREEN counts its own, so a
  // retry after GREEN cannot collide with an earlier RED directory.
  const redOrdinal = job.attempts.filter((attempt) => attempt.stage === "red").length + 1;
  const stageDir = join(runtimeState.projectDir, ".espec", "work", job.jobId, `red-${redOrdinal}`);
  const promptContext: PromptContext = {
    planId: job.planId,
    rev: job.rev,
    goal: (plan as unknown as Plan).goal,
    body: (plan as unknown as Plan).body,
    baselineOid: job.baselineOid,
    specPaths: config.specPaths,
  };
  const redPrompt = buildRedPrompt(loadPrompt(runtimeState.projectDir, config.prompts.red), promptContext, stageDir);
  const input: RedStageInput = {
    baselineOid: job.baselineOid,
    projectDir: runtimeState.projectDir,
    stageDir,
    specPaths: [...config.specPaths],
    checks: config.checks.red.map((argv) => [...argv]),
    redPrompt,
    model: parseModel(config.model),
  };

  await runtime.commit(async (tx) => {
    const created = await tx.createTask(RedStageTask, input, {
      ownership: { kind: "task", taskId: task.id },
    });
    const draft = await draftJob(tx, task.id);
    const attempt: Attempt = {
      taskId: String(created),
      stage: "red",
      dir: `.espec/work/${job.jobId}/red-${redOrdinal}`,
    };
    draft.attempts.push(attempt);
    draft.phase = "red";
    return {
      status: "waiting",
      checkpoint: { phase: "red", work: { step: "decide", attemptIndex, stageTaskId: created as number } },
      on: [created],
      policy: "allSettled",
    };
  }, context);
}

export async function decideRed(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const attemptIndex = requiredIndex(work);
  const stageTaskId = work.stageTaskId;
  if (stageTaskId === undefined) {
    throw new Error("espec.job decide step has no stage task");
  }

  const outcomes = await runtime.outcomes([stageTaskId as TaskId<RedStageResult>], context);
  const outcome = outcomes[0];
  if (outcome === undefined) {
    throw new Error("espec.job lost the RED stage outcome");
  }

  if (outcome.status !== "completed") {
    const reason =
      outcome.status === "failed"
        ? outcome.error.message
        : outcome.status === "aborted"
          ? "RED stage was aborted"
          : outcome.status === "faulted"
            ? outcome.error.message
            : outcome.reason;
    await parkNeedsHuman(task, runtime, context, work, `RED stage ${outcome.status}: ${reason}`);
    return;
  }

  const result = outcome.result;
  const failedCheck = result.checks.find((check) => check.exitCode !== 0);
  if (failedCheck !== undefined) {
    await parkNeedsHuman(
      task,
      runtime,
      context,
      work,
      `checks.red failed: ${failedCheck.argv.join(" ")} (exit ${failedCheck.exitCode})`,
    );
    return;
  }

  const job = await readJob(runtime, task.id, context);
  const attempt = job.attempts[attemptIndex];
  if (attempt === undefined) {
    await parkNeedsHuman(task, runtime, context, work, "RED stage has no attempt to validate");
    return;
  }

  await runtime.commit(async (tx) => {
    const draft = await draftJob(tx, task.id);
    const target = draft.attempts[attemptIndex];
    if (target === undefined) throw new Error("espec.job attempt disappeared before capture");
    // MVP.md §7: persisted before capture so recovery can reproduce commit metadata.
    if (target.captureAt === undefined) target.captureAt = new Date().toISOString();
    draft.phase = "red";
    return { status: "running", checkpoint: { phase: "red", work: { step: "capture", attemptIndex } } };
  }, context);
}

export async function captureRed(
  task: RunningJob,
  runtime: JobRuntime,
  context: Context,
  work: JobWork,
): Promise<void> {
  const attemptIndex = requiredIndex(work);
  const job = await readJob(runtime, task.id, context);
  const attempt = job.attempts[attemptIndex];
  if (attempt === undefined) {
    throw new Error("espec.job capture step has no attempt");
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
          checkpoint: { phase: "red", work: { step: "capture", attemptIndex } },
        };
      },
      context,
    );
    return;
  }

  const runtimeState = workflowRuntime();
  const config = runtimeConfig();
  const hooks = runtimeState.hooks;
  if (hooks?.beforeCapture !== undefined) {
    await hooks.beforeCapture(
      { projectDir: runtimeState.projectDir, job, attempt },
      runtime.signal,
    );
  }

  let oid: string;
  try {
    const captured = await capture(
      resolve(runtimeState.projectDir, attempt.dir),
      {
        baselineOid: job.baselineOid,
        taskId: attempt.taskId,
        captureAt: attempt.captureAt,
        message: `espec capture ${attempt.taskId}`,
      },
      { restrictTo: config.specPaths, repo: runtimeState.projectDir },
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
    draft.phase = "awaiting_spec";
    draft.reason = undefined;
    return {
      status: "sleeping",
      signals: [specApproval.key(target.taskId)],
      checkpoint: {
        phase: "awaiting_spec",
        work: { step: "gate", attemptIndex },
      },
    };
  }, context);
}
