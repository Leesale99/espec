/**
 * The sole job lifecycle writer (MVP.md §1, §11). This module creates the job
 * task, writes its `Job` checkpoint document, starts and waits for the RED stage
 * child, performs the host capture, sleeps on the spec-approval signal, sleeps on
 * the promote signal, and writes the next phase.
 *
 * Everything durable is a small step derived from the checkpoint plus Git:
 *
 *   red/start   → create the attempt + `espec.red` child, wait
 *   red/decide  → checks.red; persist captureAt
 *   red/capture → capture (stable metadata); sleep on the spec signal
 *   awaiting_spec/gate → match the signal; remember the approved OID
 *   green/start → create the attempt + `espec.green` child, wait
 *   green/decide → persist captureAt (no checks.green: post-mvp)
 *   green/capture → candidate capture (no restrictTo); phase proving
 *   proving/prove → runProve; persist the Proof; phase proved | needs_human
 *   proved/promote → match the promote signal; CAS the branch; phase done
 *   needs_human → sleep on the retry key; a `/retry` re-runs red or green
 *
 * A kill mid-agent leaves no capture. A kill after checks but before capture
 * leaves `captureAt` committed; resume re-runs the capture step and
 * `git/capture.ts` recomputes the same commit and rewrites the ref. The
 * approval subject is persisted on the checkpoint at the spec gate, never
 * re-derived, because retries add attempts later.
 *
 * A retry never re-baselines and never re-resolves `refs/heads/<branch>`: the job
 * input is immutable for its whole life, and attempts are only ever appended.
 */
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineTask,
  type Extension,
  type RunningTask,
  type SignalKey,
  type TaskId,
  type TaskRuntime,
  type Tx,
} from "@earendil-works/pi-durable";

import { CHECK_TIMEOUT_MS, CONFIG_FILE, loadConfig, type EspecConfig } from "../config.ts";
import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import type { Attempt, Job, Plan, Proof } from "../domain/models.ts";
import {
  AgentTask,
  buildGreenPrompt,
  buildRedPrompt,
  loadPrompt,
  parseModel,
  type AgentModel,
  type AgentRunContext,
  type AgentRunner,
  type AgentTaskRuntime,
  type PromptContext,
} from "../execution/agent.ts";
import { capture } from "../git/capture.ts";
import {
  materializeGreenStage,
  runGreenAgent,
  type GreenStageResult,
} from "../operations/green.ts";
import { validateAndPromote } from "../operations/promote.ts";
import { runProve, writeProof } from "../operations/prove.ts";
import {
  materializeRedStage,
  runRedAgent,
  runRedChecks,
  type RedStageResult,
} from "../operations/red.ts";
import { JOB_TASK_KIND, JobDoc, PlanDoc, ProofDoc, type Store } from "../runtime/store.ts";
import { promoteRequest, specApproval, stageRetry, type StageRetryPayload } from "./signals.ts";

/** Task kinds installed by this module. The job kind is the one `/start` scans. */
export const RED_STAGE_TASK_KIND = "espec.red";
export const GREEN_STAGE_TASK_KIND = "espec.green";
export const AGENT_TASK_KIND = "espec.agent";

const JOB_TASK_NAME = "espec.job";
// Under Node's 2^31-1 ms timer ceiling; a parked phase wakes and re-parks.
const PARK_MS = 1000 * 60 * 60 * 24 * 20;

/* -------------------------------------------------------------------------- */
/* Workflow runtime (explicit dependencies, one writer per process)            */
/* -------------------------------------------------------------------------- */

export interface BeforeCaptureInfo {
  readonly projectDir: string;
  readonly job: Job;
  readonly attempt: Attempt;
}

export interface AfterPromoteInfo {
  readonly projectDir: string;
  readonly job: Job;
  readonly candidateOid: string;
}

/** Test-only observation points; production passes nothing. */
export interface WorkflowHooks {
  beforeCapture?(info: BeforeCaptureInfo, signal: AbortSignal): void | Promise<void>;
  /**
   * Right after the CAS moved the branch and before the `done` + terminal commit:
   * the window where the ref is promoted but the job still looks live.
   */
  afterPromote?(info: AfterPromoteInfo, signal: AbortSignal): void | Promise<void>;
}

export interface WorkflowConfiguration {
  readonly projectDir: string;
  readonly agents?: AgentRunner;
  readonly hooks?: WorkflowHooks;
  readonly config?: EspecConfig;
}

interface WorkflowRuntimeState {
  readonly projectDir: string;
  readonly agents?: AgentRunner;
  readonly hooks?: WorkflowHooks;
  readonly config?: EspecConfig;
}

let workflowRuntimeState: WorkflowRuntimeState | undefined;

/** A failed `git` spawn, distinct from a branch that does not exist. */
const GIT_SPAWN_FAILED = "GIT_SPAWN_FAILED";

/**
 * Install the process-wide workflow dependencies. `runtime/store.ts` calls this
 * on first writer open and callers may replace it explicitly. The configuration
 * is process-global because pi-durable extensions are installed before open;
 * one process can only drive one project's workflow at a time.
 */
export function configureWorkflow(options: WorkflowConfiguration): void {
  workflowRuntimeState = {
    projectDir: resolve(options.projectDir),
    agents: options.agents,
    hooks: options.hooks,
    config: options.config,
  };
}

/** The installed workflow configuration, for callers that must not clobber it. */
export function currentWorkflowConfiguration(): WorkflowConfiguration | undefined {
  const state = workflowRuntimeState;
  if (state === undefined) return undefined;
  return {
    projectDir: state.projectDir,
    ...(state.agents === undefined ? {} : { agents: state.agents }),
    ...(state.hooks === undefined ? {} : { hooks: state.hooks }),
    ...(state.config === undefined ? {} : { config: state.config }),
  };
}

function workflowRuntime(): WorkflowRuntimeState {
  if (workflowRuntimeState === undefined) {
    throw new EspecError(ERROR_CODES.configInvalid, "workflow runtime is not configured");
  }
  return workflowRuntimeState;
}

function runtimeConfig(): EspecConfig {
  const runtime = workflowRuntime();
  return runtime.config ?? loadConfig(join(runtime.projectDir, CONFIG_FILE));
}

function runtimeAgents(): AgentRunner {
  const agents = workflowRuntime().agents;
  if (agents === undefined) {
    throw new EspecError(ERROR_CODES.configInvalid, "no agent runner configured");
  }
  return agents;
}

/* -------------------------------------------------------------------------- */
/* /start                                                                     */
/* -------------------------------------------------------------------------- */

export interface StartJobOptions {
  readonly agents?: AgentRunner;
  readonly hooks?: WorkflowHooks;
  readonly config?: EspecConfig;
}

export interface StartedJob {
  readonly jobId: string;
  readonly taskId: TaskId<null>;
  readonly job: Job;
}

/**
 * Resolve the plan's latest revision, resolve the baseline once, refuse a second
 * live job, then create the job task and its initial checkpoint atomically. The
 * task input stays `{ planId, rev, baselineOid }` forever.
 */
export async function startJob(
  store: Store,
  planId: string,
  options: StartJobOptions = {},
): Promise<StartedJob> {
  const previous = workflowRuntimeState;
  const sameProject = previous?.projectDir === resolve(store.projectDir) ? previous : undefined;
  const config = options.config ?? sameProject?.config ?? loadConfig(join(store.projectDir, CONFIG_FILE));

  // Fail before creating a task if a prompt a stage needs is unreadable. This
  // also runs before the slot check, so a rejected `/start` leaves no config
  // mutation behind either.
  loadPrompt(store.projectDir, config.prompts.red);
  loadPrompt(store.projectDir, config.prompts.green);

  const plan = await store.harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
  if (plan === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `plan ${planId} does not exist`);
  }
  const resolvedPlan = plan as unknown as Plan;

  await assertSlotFree(store);

  // Only now is this `/start` admitted: install its workflow config. If the
  // rest of the start rejects, put the previous global config back so a failed
  // command cannot leave injected agents or hooks installed.
  configureWorkflow({
    projectDir: store.projectDir,
    agents: options.agents ?? sameProject?.agents,
    hooks: options.hooks,
    config,
  });

  try {
    const baselineOid = await resolveBaseline(store.projectDir, config.branch);

    const root = await store.harness.root(BACKGROUND_CONTEXT);
    const input: JobInput = { planId: resolvedPlan.planId, rev: resolvedPlan.rev, baselineOid };

    const created = await root.commit(async (tx) => {
      const taskId = await tx.createTask(JobTask, input, {
        ownership: { kind: "conversation" },
        conversationId: root.id,
        // The plan view's conversation stays usable; the job is still scheduled and
        // still survives a close/reopen.
        background: true,
      });

      const job: Job = {
        jobId: String(taskId),
        planId: resolvedPlan.planId,
        rev: resolvedPlan.rev,
        baselineOid,
        phase: "red",
        attempts: [],
      };
      const draft = await tx.doc(JobDoc, taskId);
      assignJson(draft, job);
      return { taskId, job };
    }, BACKGROUND_CONTEXT);

    store.resume();
    return { jobId: created.job.jobId, taskId: created.taskId as TaskId<null>, job: created.job };
  } catch (error) {
    workflowRuntimeState = previous;
    throw error;
  }
}

async function assertSlotFree(store: Store): Promise<void> {
  let cursor: Awaited<ReturnType<Store["storage"]["scanTasks"]>>["next"];
  do {
    const page = await store.storage.scanTasks({ kind: JOB_TASK_KIND }, 100, cursor, BACKGROUND_CONTEXT);
    const live = page.items.find((task) => task.state.status !== "terminal");
    if (live !== undefined) {
      throw new EspecError(
        ERROR_CODES.slotBusy,
        `job ${String(live.id)} is still ${live.state.status}; only one job slot is available`,
      );
    }
    cursor = page.next;
  } while (cursor !== undefined);
}

function resolveBaseline(projectDir: string, branch: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["rev-parse", `refs/heads/${branch}^{commit}`], {
      cwd: projectDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error: Error) => {
      reject(
        new EspecError(
          GIT_SPAWN_FAILED,
          `cannot run git to resolve the baseline: ${error.message}`,
          error,
        ),
      );
    });
    child.once("close", (code: number | null) => {
      if (code === 0 && stdout.trim().length > 0) {
        resolvePromise(stdout.trim());
        return;
      }
      reject(
        new EspecError(
          ERROR_CODES.notFound,
          `cannot resolve refs/heads/${branch} in ${projectDir}: ${stderr.trim() || `exit ${String(code)}`}`,
        ),
      );
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Job task                                                                   */
/* -------------------------------------------------------------------------- */

interface JobInput {
  readonly planId: string;
  readonly rev: number;
  readonly baselineOid: string;
}

type JobTaskPhase = "red" | "awaiting_spec" | "green" | "proving" | "proved" | "needs_human";
type JobStep = "start" | "decide" | "capture" | "gate" | "prove" | "promote" | "parked";

interface JobWork {
  readonly step: JobStep;
  readonly attemptIndex?: number;
  readonly stageTaskId?: number;
  /** Persisted at the spec gate: the approval subject is never re-derived. */
  readonly specCommitOid?: string;
  /** Persisted with the passed PROVE: names the sleep's single-use signal key. */
  readonly proofId?: string;
}

type JobState =
  | { phase: "red"; work: JobWork }
  | { phase: "awaiting_spec"; work: JobWork }
  | { phase: "green"; work: JobWork }
  | { phase: "proving"; work: JobWork }
  | { phase: "proved"; work: JobWork }
  | { phase: "needs_human"; work: JobWork }
  // Phase 1's fake-job fixture created `espec.job` task records with a `parked`
  // checkpoint and no definition; keep those records parkable rather than
  // faulting them when this definition is installed.
  | { phase: "parked"; work?: JobWork };

type JobRuntime = TaskRuntime<JobInput, JobState, null, object>;

/**
 * The PROVE id a job's current attempt set deterministically yields, e.g.
 * `<jobId>-green-1` (MVP.md §3: derived from the checkpoint, never a clock).
 * Shared with the commands so `/promote` names the key the workflow sleeps on.
 */
export function proofIdFor(job: Job): string {
  return `${job.jobId}-green-${greenAttemptCount(job, job.attempts.length)}`;
}

/** GREEN attempts among the first `upTo` attempts: the ordinal of the latest one. */
function greenAttemptCount(job: Job, upTo: number): number {
  return job.attempts.slice(0, upTo).filter((attempt) => attempt.stage === "green").length;
}

/** The job lifecycle. Only this task writes the `Job` document. */
export const JobTask = defineTask<JobInput, JobState, null>({
  name: JOB_TASK_NAME,
  version: 1,
  initial: () => ({ phase: "red", work: { step: "start" } }),
  phases: {
    red: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      switch (work.step) {
        case "start":
          return startRed(task, runtime, context);
        case "decide":
          return decideRed(task, runtime, context, work);
        case "capture":
          return captureRed(task, runtime, context, work);
        default:
          throw new Error(`espec.job red step ${work.step} is not runnable`);
      }
    },
    awaiting_spec: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      return gate(task, runtime, context, work);
    },
    green: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      switch (work.step) {
        case "start":
          return startGreen(task, runtime, context, work);
        case "decide":
          return decideGreen(task, runtime, context, work);
        case "capture":
          return captureGreen(task, runtime, context, work);
        default:
          throw new Error(`espec.job green step ${work.step} is not runnable`);
      }
    },
    proving: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      if (work.step !== "prove") {
        throw new Error(`espec.job proving step ${work.step} is not runnable`);
      }
      return proveJob(task, runtime, context, work);
    },
    proved: async (task, runtime, context) => {
      const work = task.state.checkpoint.work;
      if (work.step === "promote" && work.proofId !== undefined) {
        return promoteProved(task, runtime, context, work, work.proofId);
      }
      // A checkpoint from before Phase 4 (`parked`/`prove`) parks forever, as it always did.
      return park(task, runtime, context, task.state.checkpoint);
    },
    needs_human: async (task, runtime, context) =>
      retryOrPark(task, runtime, context, task.state.checkpoint.work),
    parked: async (task, runtime, context) => park(task, runtime, context, task.state.checkpoint),
  },
  // The only abort path. pi-durable aborts the tasks this one owns before the
  // abort invocation runs, so a live stage child never outlives the job. The
  // phase write is durable evidence only for the window before this commit's
  // terminal transition retires the task-scoped `Job` document, so a legacy or
  // absent checkpoint skips it and still ends the task `aborted`.
  abort: async (task, runtime, context) => {
    const existing = await runtime.snapshot(JobDoc, task.id, context);
    await runtime.commit(async (tx) => {
      if (existing !== undefined) {
        const job = await draftJob(tx, task.id);
        job.phase = "aborted";
      }
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context);
  },
});

async function startRed(task: RunningJob, runtime: JobRuntime, context: Context): Promise<void> {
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

async function decideRed(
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

async function captureRed(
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

async function gate(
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

async function startGreen(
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

async function decideGreen(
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

async function captureGreen(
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

async function proveJob(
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

/**
 * Sleep on the promote request, then validate it against the persisted `Proof` and
 * move the branch. Any refusal is a human problem: `needs_human` with one reason
 * line and a sleep that waits on nothing, so the same signal cannot be replayed.
 */
async function promoteProved(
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

async function park(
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

async function parkNeedsHuman(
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

/**
 * The retry key a park sleeps on: the last attempt's task id. A retry appends a new
 * attempt, so its next park lists a different, unused key: the key is single-use and
 * a park can only be retried once. No attempt yet: no key, so time alone wakes it.
 */
function retryKeys(job: Job): readonly SignalKey<StageRetryPayload>[] {
  const lastAttempt = job.attempts.at(-1);
  return lastAttempt === undefined ? [] : [stageRetry.key(lastAttempt.taskId)];
}

/** The checkpoint work a park keeps: its index and the approved spec commit, never a proof id. */
function parkedWork(work: JobWork): JobWork {
  return {
    step: "parked",
    ...(work.attemptIndex === undefined ? {} : { attemptIndex: work.attemptIndex }),
    ...(work.specCommitOid === undefined ? {} : { specCommitOid: work.specCommitOid }),
  };
}

/** What a delivered retry payload asks for, or why it is refused. */
type RetryDecision =
  | { readonly kind: "retry-red" }
  | { readonly kind: "retry-green"; readonly specCommitOid: string }
  | { readonly kind: "reject"; readonly reason: string };

/**
 * Validate a retry payload against the job. `/retry` validates too; this is the
 * second gate, so a hand-rolled signal cannot move a job where the loop cannot
 * carry it (a GREEN retry with no approved spec, or one before any GREEN ran).
 */
function decideRetry(payload: StageRetryPayload, job: Job, work: JobWork): RetryDecision {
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
async function rejectRetry(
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
async function retryOrPark(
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

/* -------------------------------------------------------------------------- */
/* RED stage child task                                                       */
/* -------------------------------------------------------------------------- */

interface RedStageInput {
  readonly baselineOid: string;
  readonly projectDir: string;
  readonly stageDir: string;
  readonly specPaths: string[];
  readonly checks: string[][];
  readonly redPrompt: string;
  readonly model: AgentModel;
}

type RedStageState =
  | { phase: "materialize" }
  | { phase: "agent" }
  | { phase: "checks"; agentOutput: string };

type RedStageRuntime = TaskRuntime<RedStageInput, RedStageState, RedStageResult, object>;

/** The RED stage itself; it never touches the Job document, phases, or signals. */
export const RedStageTask = defineTask<RedStageInput, RedStageState, RedStageResult>({
  name: RED_STAGE_TASK_KIND,
  version: 1,
  initial: () => ({ phase: "materialize" }),
  phases: {
    materialize: async (task, runtime, context) => {
      await materializeRedStage({
        projectDir: task.input.projectDir,
        stageDir: task.input.stageDir,
        baselineOid: task.input.baselineOid,
      });
      await runtime.commit(() => ({ status: "running", checkpoint: { phase: "agent" } }), context);
    },
    agent: async (task, runtime, context) => {
      const agentOutput = await runRedAgent({
        projectDir: task.input.projectDir,
        stageDir: task.input.stageDir,
        baselineOid: task.input.baselineOid,
        agent: runtimeAgents(),
        agentContext: agentContext(runtime, context),
        prompt: task.input.redPrompt,
        model: task.input.model,
      });
      await runtime.commit(
        () => ({ status: "running", checkpoint: { phase: "checks", agentOutput } }),
        context,
      );
    },
    checks: async (task, runtime, context) => {
      const config = runtimeConfig();
      const checks = await runRedChecks({
        stageDir: task.input.stageDir,
        checks: task.input.checks,
        logDir: join(task.input.projectDir, ".espec", "logs", String(task.id)),
        signal: runtime.signal,
        timeoutMs: config.timeouts?.checks ?? CHECK_TIMEOUT_MS,
      });
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: {
            status: "completed",
            result: { agentOutput: task.state.checkpoint.agentOutput, checks },
          },
        }),
        context,
      );
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/* -------------------------------------------------------------------------- */
/* GREEN stage child task                                                     */
/* -------------------------------------------------------------------------- */

interface GreenStageInput {
  readonly baselineOid: string;
  readonly projectDir: string;
  readonly stageDir: string;
  readonly specPaths: string[];
  readonly greenPrompt: string;
  readonly model: AgentModel;
}

type GreenStageState =
  | { phase: "materialize" }
  | { phase: "agent" }
  | { phase: "completed"; agentOutput: string };

type GreenStageRuntime = TaskRuntime<GreenStageInput, GreenStageState, GreenStageResult, object>;

/**
 * The GREEN stage itself: materialize without the specs, run the agent, settle.
 * No `checks.green` (post-mvp), no capture, no phase, no Job document.
 */
export const GreenStageTask = defineTask<GreenStageInput, GreenStageState, GreenStageResult>({
  name: GREEN_STAGE_TASK_KIND,
  version: 1,
  initial: () => ({ phase: "materialize" }),
  phases: {
    materialize: async (task, runtime, context) => {
      await materializeGreenStage({
        projectDir: task.input.projectDir,
        stageDir: task.input.stageDir,
        baselineOid: task.input.baselineOid,
        specPaths: task.input.specPaths,
      });
      await runtime.commit(() => ({ status: "running", checkpoint: { phase: "agent" } }), context);
    },
    agent: async (task, runtime, context) => {
      const agentOutput = await runGreenAgent({
        projectDir: task.input.projectDir,
        stageDir: task.input.stageDir,
        baselineOid: task.input.baselineOid,
        specPaths: task.input.specPaths,
        agent: runtimeAgents(),
        agentContext: agentContext(runtime, context),
        prompt: task.input.greenPrompt,
        model: task.input.model,
      });
      await runtime.commit(
        () => ({ status: "running", checkpoint: { phase: "completed", agentOutput } }),
        context,
      );
    },
    completed: async (task, runtime, context) => {
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: {
            status: "completed",
            result: { agentOutput: task.state.checkpoint.agentOutput },
          },
        }),
        context,
      );
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

function agentContext(runtime: RedStageRuntime | GreenStageRuntime, context: Context): AgentRunContext {
  return { runtime: runtime as unknown as AgentTaskRuntime, context };
}

/* -------------------------------------------------------------------------- */
/* Extension                                                                  */
/* -------------------------------------------------------------------------- */

/** Install before the harness opens so resumed job/stage tasks can run. */
export const especTasks: Extension = defineExtension({
  name: "espec",
  tasks: [JobTask, RedStageTask, GreenStageTask, AgentTask],
});

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

type RunningJob = RunningTask<JobInput, JobState, null>;

async function readJob(runtime: JobRuntime, taskId: TaskId<null>, context: Context): Promise<Job> {
  const job = await runtime.snapshot(JobDoc, taskId, context);
  if (job === undefined) {
    throw new EspecError(ERROR_CODES.notFound, `job checkpoint for task ${String(taskId)} is missing`);
  }
  return job as unknown as Job;
}

async function draftJob(tx: Tx, taskId: TaskId): Promise<Job> {
  return (await tx.doc(JobDoc, taskId)) as unknown as Job;
}

function requiredIndex(work: JobWork): number {
  if (work.attemptIndex === undefined) {
    throw new Error(`espec.job ${work.step} step has no attempt index`);
  }
  return work.attemptIndex;
}

function oneLine(value: string): string {
  const flattened = value.replace(/\s+/g, " ").trim();
  return flattened.length <= 500 ? flattened : `${flattened.slice(0, 497)}...`;
}

function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }
}
