/**
 * The phase-run join helper: the create-child, park-waiting, outcomes-read, and `PhaseRun` bookkeeping the
 * supervisor shares across RED, GREEN, PROVE, and PROMOTE, plus the facts every spawned phase is handed.
 *
 * Why: every spawn/join phase has the same shape — create the child and park `waiting` in one commit, then read
 * the child's journaled outcome and record the run's receipt in the commit that stores the next state. Keeping
 * that shape in one place means the supervisor file is policy only (which phase, which receipt, when a human is
 * parked), and the atomicity rule that makes a restart idempotent — creation and the wait are one commit — has
 * exactly one implementation to review. It is still the JobTask that decides; this module never chooses a phase.
 *
 * Depends on: pi-durable's task/transaction DSL, the state barrel's `JobDoc`/`PhaseRun` vocabulary, the park
 * helper, and the supervisor's input/checkpoint/result types. Consumers: the JobTask's spawn/join phases.
 */
import type { ConversationId, NextTaskState, TaskId, TaskRuntime, TaskOutcome, Tx } from "@earendil-works/pi-durable";
import { JobDoc, type JobDocValue, type PhaseRun, type SandboxRef } from "../state/index.ts";
import type { JobCheckpoint, JobInput, JobPhaseName, JobResult } from "./job.ts";
import { parkForHuman } from "./needs-human.ts";
import type { CaptureSpec } from "./red.ts";

/** The runtime the supervisor is handed, named here so the phase-run helpers can take it. */
export type JobRuntime = TaskRuntime<JobInput, JobCheckpoint, JobResult, object>;

/** The invocation context, derived from the not-re-exported `Context` type pi-durable passes through. */
export type JobContext = Parameters<JobRuntime["commit"]>[1];

/** What every phase run is handed: the plan key and the plan-derived facts admission already resolved. */
export type PhaseFacts = {
  planId: string;
  /** The plan's test command, threaded to RED's capture check. */
  capture?: CaptureSpec;
  /** The plan's workspace, threaded to the phase conversation's `SandboxDoc`. */
  workspace?: SandboxRef;
};

/** The shared phase facts, without job-only fields (PROVE's suite is threaded to PROVE itself). */
export function phaseFacts(input: PhaseFacts): PhaseFacts {
  return {
    planId: input.planId,
    ...(input.capture === undefined ? {} : { capture: input.capture }),
    ...(input.workspace === undefined ? {} : { workspace: input.workspace }),
  };
}

/** What a joined phase hands the run registry: its conversation and the submission's deterministic requestId. */
export type RunReceipt = {
  conversationId?: ConversationId;
  requestId?: string;
};

/** One spawn: the definition and its input live in `create`, so the child is made inside the creating commit. */
export type PhaseSpawn<Result, Checkpoint extends JobCheckpoint> = {
  /** The JobDoc phase the job records while the child runs. */
  phase: JobPhaseName;
  /** Present for counted phases: they spend an attempt and register a `PhaseRun` in the same commit. */
  run?: PhaseRun["phase"];
  /** The waiting checkpoint; it must carry the child this helper just created. */
  checkpoint: (child: TaskId<Result>) => Checkpoint;
  /**
   * Create the child with `tx.createTask()`, including the ownership the phase needs. The facts are the ones the
   * creating commit resolved: `attempt` is the run's attempt number (0 for an uncounted phase), `forkOf` is the
   * phase's newest registered conversation (the fork point of a supervisor-level re-entry), and `job` is the
   * committed account the same commit read.
   */
  create: (tx: Tx, facts: PhaseSpawnFacts) => Promise<TaskId<Result>>;
};

/** What the creating commit resolved for one child: its attempt, its fork point, and the JobDoc it read. */
export type PhaseSpawnFacts = {
  attempt: number;
  forkOf?: ConversationId;
  job: JobDocValue;
};

/** One advance: the commit that stores the next phase and closes the run it just joined. */
export type PhaseAdvance<Checkpoint extends JobCheckpoint> = {
  /** The JobDoc phase the job records next. */
  next: JobPhaseName;
  checkpoint: Checkpoint;
  /** The run this join ends, with the receipt its outcome carried. */
  close?: { run: PhaseRun["phase"]; receipt?: RunReceipt };
  /** Any additional JobDoc write this phase's join owns (PROVE's proof receipt), in the same commit. */
  receipt?: (job: JobDocValue) => void;
};

/**
 * Spawn a phase child and park `waiting` on it in one commit: creation and the wait cannot be separated by a
 * restart, so a rerun never creates a duplicate child. Counted phases also spend one attempt and push the
 * `PhaseRun` the join later closes. The attempt is the supervisor's counter plus one, and the fork point is the
 * phase's newest registered conversation, so a supervisor-level re-entry branches the previous run's own work.
 */
export async function spawnPhase<Result, Checkpoint extends JobCheckpoint = JobCheckpoint>(
  runtime: JobRuntime,
  context: JobContext,
  planId: string,
  spawn: PhaseSpawn<Result, Checkpoint>,
): Promise<void> {
  const at = runtime.now();
  await runtime.commit(async (tx) => {
    const job = await tx.doc(JobDoc, planId, { planId });
    const attempt = spawn.run === undefined ? 0 : job.attempts[spawn.run] + 1;
    const forkOf = spawn.run === undefined ? undefined : latestConversation(job, spawn.run);
    const child = await spawn.create(tx, {
      attempt,
      ...(forkOf === undefined ? {} : { forkOf }),
      job,
    });
    job.phase = spawn.phase;
    if (spawn.run !== undefined) {
      job.attempts[spawn.run] = attempt;
      job.runs.push({ phase: spawn.run, attempt, startedAt: at });
    }
    return {
      status: "waiting",
      checkpoint: spawn.checkpoint(child),
      on: [child],
      policy: "allSettled",
    };
  }, context);
}

/** A spawn/join phase that can park: the counted phases and PROMOTE. */
export type JoinPhase = PhaseRun["phase"] | "promote";

/** Whether a parking phase keeps a `PhaseRun` (PROMOTE registers none). */
function isRunPhase(phase: JoinPhase): phase is PhaseRun["phase"] {
  return phase === "red" || phase === "green" || phase === "prove";
}

/** The conversation a failed phase task named in its typed failure detail, when it reached one. */
function failureConversation<Result>(outcome: TaskOutcome<Result> | undefined): ConversationId | undefined {
  if (outcome?.status !== "failed") return undefined;
  const detail = outcome.error.detail;
  if (detail === undefined || detail === null || typeof detail !== "object" || Array.isArray(detail)) {
    return undefined;
  }
  const value = (detail as { [key: string]: unknown })["conversationId"];
  return typeof value === "number" ? (value as ConversationId) : undefined;
}

/**
 * Join a woken child and park the job for a human when it did not complete: the one response every spawn/join
 * phase has to a missing verdict. The failed run's conversation (when the phase named one) is registered on the
 * newest `PhaseRun` in the same park commit, so a re-entry can fork the work that failed. `receipt` is the phase's
 * own JobDoc write, if it has one; the supervisor still decides what a park means and which phase follows a
 * completed join.
 */
export async function joinOrPark<Result>(
  runtime: JobRuntime,
  context: JobContext,
  planId: string,
  from: JoinPhase,
  child: TaskId<Result>,
  receipt?: (job: JobDocValue) => void,
): Promise<Result | undefined> {
  const [outcome] = await runtime.outcomes<Result>([child], context);
  if (outcome?.status === "completed") return outcome.result;
  const conversationId = failureConversation(outcome);
  await parkForHuman(runtime, planId, from, context, (job) => {
    if (conversationId !== undefined && isRunPhase(from)) {
      closePhaseRun(job, from, runtime.now(), { conversationId });
    }
    receipt?.(job);
  });
  return undefined;
}

/** The conversation a phase run registered, newest first: the workspace PROVE and PROMOTE must resolve. */
export function latestConversation(job: JobDocValue, phase: PhaseRun["phase"]): ConversationId | undefined {
  for (let index = job.runs.length - 1; index >= 0; index -= 1) {
    const run = job.runs[index];
    if (run?.phase === phase && run.conversationId !== undefined) return run.conversationId;
  }
  return undefined;
}

/** Close the newest run of one phase with the joined receipt: when it ended and which conversation answered. */
export function closePhaseRun(
  job: JobDocValue,
  phase: PhaseRun["phase"],
  at: number,
  receipt?: RunReceipt,
): void {
  for (let index = job.runs.length - 1; index >= 0; index -= 1) {
    const run = job.runs[index];
    if (run?.phase !== phase) continue;
    run.endedAt = at;
    if (receipt?.conversationId !== undefined) run.conversationId = receipt.conversationId;
    if (receipt?.requestId !== undefined) run.requestId = receipt.requestId;
    return;
  }
}

/**
 * Store the next phase and close the joined run in one commit, with any receipt this join owns. The policy that
 * chose the next phase, and whether to park instead, stays in the supervisor.
 */
export async function advancePhase<Checkpoint extends JobCheckpoint>(
  runtime: JobRuntime,
  context: JobContext,
  planId: string,
  advance: PhaseAdvance<Checkpoint>,
): Promise<void> {
  const at = runtime.now();
  await runtime.commit(async (tx) => {
    const job = await tx.doc(JobDoc, planId, { planId });
    job.phase = advance.next;
    if (advance.close !== undefined) closePhaseRun(job, advance.close.run, at, advance.close.receipt);
    advance.receipt?.(job);
    return {
      status: "running",
      checkpoint: advance.checkpoint,
    } satisfies NextTaskState<JobCheckpoint, JobResult>;
  }, context);
}
