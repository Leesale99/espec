/**
 * Host commands (MVP.md §6): the operator's intent, never lifecycle authority.
 * A command may request a `Plan` commit from the workflow (the workflow owns the
 * plan commit), ask the workflow to start a job, or carry one operator decision:
 * deliver the spec-approval, promote, or retry signal, or abort the job task.
 * `/approve`, `/promote`, and `/retry` are signal-only, and `/abort` only asks the
 * harness to abort: all four read the current checkpoint, do one thing, and
 * return. A command never writes durable records, a phase, or a ref, runs no
 * Git, and constructs no proof. It never submits text to a model either.
 *
 * `parseCommand()` is pure. `routeEditorText()` is the one structural branch:
 * non-command text is the only input that reaches a model, and every command is
 * dispatched without a submit call. Tests inject a spy submitter to assert that.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import type { EspecConfig } from "../config.ts";
import { formatEspecError } from "../domain/errors.ts";
import type { Job, Plan } from "../domain/models.ts";
import type { AgentRunner } from "../execution/agent/index.ts";
import type { Store } from "../runtime/store/index.ts";
import { startJob, proofIdFor, type StartedJob } from "../workflow/job/index.ts";
import { commitPlan } from "../workflow/plan.ts";
import { promoteRequest, specApproval, stageRetry, type RetryStage } from "../workflow/signals.ts";
import { latestStageAttempt, type PlanTurn } from "./views/plan.ts";

export type ParsedCommand =
  | { readonly kind: "commit-plan"; readonly goal: string }
  | { readonly kind: "start"; readonly planId?: string }
  | { readonly kind: "approve"; readonly specCommitOid?: string }
  | { readonly kind: "promote"; readonly candidateOid?: string }
  | { readonly kind: "retry"; readonly stage: RetryStage; readonly note?: string }
  | { readonly kind: "abort" }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "text"; readonly text: string };

export type HostCommand = Exclude<ParsedCommand, { readonly kind: "text" }>;

const USAGE = {
  commitPlan: "usage: /commit plan <goal ...>",
  start: "usage: /start [planId]",
  approve: "usage: /approve [specCommitOid]",
  promote: "usage: /promote [candidateOid]",
  retry: "usage: /retry red|green [--note <text ...>]",
  abort: "usage: /abort",
} as const;

/**
 * Parse editor text into a command or plain plan-conversation text. Whitespace
 * splits argv, so a goal is the rest of the line joined by single spaces.
 */
export function parseCommand(text: string): ParsedCommand {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return { kind: "text", text: trimmed };

  const words = trimmed.split(/\s+/);
  const name = words[0] ?? "";

  if (name === "/commit") {
    if (words[1] !== "plan") {
      return { kind: "invalid", message: "usage: /commit plan <goal ...>" };
    }
    const goal = words.slice(2).join(" ").trim();
    if (goal.length === 0) return { kind: "invalid", message: USAGE.commitPlan };
    return { kind: "commit-plan", goal };
  }

  if (name === "/start") {
    const args = words.slice(1);
    if (args.length > 1) return { kind: "invalid", message: USAGE.start };
    const planId = args[0];
    return planId === undefined ? { kind: "start" } : { kind: "start", planId };
  }

  if (name === "/approve") {
    const args = words.slice(1);
    if (args.length > 1) return { kind: "invalid", message: USAGE.approve };
    const specCommitOid = args[0];
    return specCommitOid === undefined ? { kind: "approve" } : { kind: "approve", specCommitOid };
  }

  if (name === "/promote") {
    const args = words.slice(1);
    if (args.length > 1) return { kind: "invalid", message: USAGE.promote };
    const candidateOid = args[0];
    return candidateOid === undefined ? { kind: "promote" } : { kind: "promote", candidateOid };
  }

  if (name === "/retry") {
    const args = words.slice(1);
    const stage = args[0];
    if (stage !== "red" && stage !== "green") return { kind: "invalid", message: USAGE.retry };
    const rest = args.slice(1);
    if (rest.length === 0) return { kind: "retry", stage };
    // No flag parser: `--note` is the only flag and takes the rest of the line.
    if (rest[0] !== "--note") return { kind: "invalid", message: USAGE.retry };
    const note = rest.slice(1).join(" ").trim();
    if (note.length === 0) return { kind: "invalid", message: USAGE.retry };
    return { kind: "retry", stage, note };
  }

  if (name === "/abort") {
    if (words.length > 1) return { kind: "invalid", message: USAGE.abort };
    return { kind: "abort" };
  }

  return { kind: "invalid", message: `unknown command: ${name}` };
}

/** The body committed with a plan: the conversation so far, or the goal alone. */
export function planBody(turns: readonly PlanTurn[], goal: string): string {
  if (turns.length === 0) return goal;
  return turns.map((turn) => `${turn.role}: ${turn.text}`).join("\n\n");
}

/** What a command needs: the store, the config, and the client's own plan context. */
export interface CommandRuntime {
  readonly projectDir: string;
  readonly store: Store;
  readonly config: EspecConfig;
  /** Fake/injected stage runner; undefined uses the workflow's configured default. */
  readonly agents?: AgentRunner;
  /** The plan conversation so far, used as `/commit plan`'s body. */
  readonly turns: readonly PlanTurn[];
  readonly newPlanId?: () => string;
  readonly now?: () => Date;
}

export interface CommandResult {
  readonly notice: string;
  readonly plan?: Plan;
  readonly started?: StartedJob;
}

export async function dispatchCommand(command: HostCommand, runtime: CommandRuntime): Promise<CommandResult> {
  try {
    switch (command.kind) {
      case "invalid":
        return { notice: command.message };
      case "commit-plan":
        return await commitPlanCommand(command.goal, runtime);
      case "start":
        return await start(command.planId, runtime);
      case "approve":
        return await approve(command.specCommitOid, runtime);
      case "promote":
        return await promote(command.candidateOid, runtime);
      case "retry":
        return await retry(command.stage, command.note, runtime);
      case "abort":
        return await abort(runtime);
    }
  } catch (error) {
    return { notice: `error: ${describeError(error)}` };
  }
}

/** `/commit plan` requests the workflow's plan-commit authority (MVP.md §6). */
async function commitPlanCommand(goal: string, runtime: CommandRuntime): Promise<CommandResult> {
  const plan = await commitPlan(
    runtime.store,
    { goal, body: planBody(runtime.turns, goal) },
    {
      ...(runtime.newPlanId === undefined ? {} : { newPlanId: runtime.newPlanId }),
      ...(runtime.now === undefined ? {} : { now: runtime.now }),
    },
  );
  return { notice: `committed plan ${plan.planId} rev ${plan.rev}`, plan };
}

async function start(planId: string | undefined, runtime: CommandRuntime): Promise<CommandResult> {
  let resolvedPlanId = planId;
  if (resolvedPlanId === undefined) {
    const latest = await runtime.store.latestPlan();
    if (latest === undefined) {
      return { notice: "no plan committed; use /commit plan <goal ...> first" };
    }
    resolvedPlanId = latest.planId;
  }

  const started = await startJob(runtime.store, resolvedPlanId, {
    agents: runtime.agents,
    config: runtime.config,
  });
  return { notice: `started job ${started.jobId} for ${resolvedPlanId} rev ${started.job.rev}`, started };
}

async function approve(specCommitOid: string | undefined, runtime: CommandRuntime): Promise<CommandResult> {
  const entry = await runtime.store.currentJob();
  if (entry === undefined) return { notice: "no live job to approve" };

  const job = entry.job;
  if (job.phase !== "awaiting_spec") {
    return { notice: withRecovery(`job ${job.jobId} is ${job.phase}; /approve waits for awaiting_spec`, job) };
  }

  // The gate is keyed by the latest RED attempt, not the latest attempt overall:
  // after a failed GREEN a later attempt exists, but only a RED capture is approvable.
  const attempt = latestStageAttempt(job, "red");
  if (attempt === undefined) return { notice: `job ${job.jobId} has no RED attempt yet` };

  const capturedOid = attempt.capturedOid;
  if (capturedOid === undefined) {
    return { notice: `job ${job.jobId} has not captured a spec commit yet` };
  }

  const oid = specCommitOid ?? capturedOid;
  if (oid !== capturedOid) {
    return {
      notice: `job ${job.jobId} captured spec ${capturedOid}, not ${oid}; nothing was sent; use /approve ${capturedOid}`,
    };
  }

  const delivered = await runtime.store.harness.signal(
    entry.taskId,
    specApproval,
    attempt.taskId,
    { specCommitOid: oid },
    BACKGROUND_CONTEXT,
  );
  return {
    notice: `spec approval ${delivered} for ${job.jobId} attempt ${attempt.taskId}`,
  };
}

/**
 * `/promote` delivers one signal and nothing else: no ref, no phase, no durable
 * write (MVP.md §2, §6). The workflow validates the payload against the persisted
 * `Proof` and owns the CAS. `proving` is accepted on purpose: an early request is
 * kept and wakes the promote sleep the moment PROVE passes.
 */
async function promote(candidateOid: string | undefined, runtime: CommandRuntime): Promise<CommandResult> {
  const entry = await runtime.store.currentJob();
  if (entry === undefined) return { notice: "no live job to promote" };

  const job = entry.job;
  if (job.phase !== "proved" && job.phase !== "proving") {
    const notice = `job ${job.jobId} is ${job.phase}; /promote waits for a proved candidate`;
    return { notice: job.reason === undefined ? notice : withRecovery(notice, job) };
  }

  const greenAttempt = job.attempts.filter((attempt) => attempt.stage === "green").at(-1);
  if (greenAttempt === undefined) return { notice: `job ${job.jobId} has no GREEN attempt yet` };

  const proofId = proofIdFor(job);
  const proof = await runtime.store.getProof(job.jobId);
  const oid = candidateOid ?? proof?.candidateOid ?? greenAttempt.capturedOid;
  if (oid === undefined) return { notice: `job ${job.jobId} has not captured a candidate yet` };

  // Refuse a mistyped OID before it spends the single-use promote key.
  if (candidateOid !== undefined && proof !== undefined && candidateOid !== proof.candidateOid) {
    return {
      notice: `candidate ${candidateOid} is not the proven candidate ${proof.candidateOid}; nothing was sent; use /promote ${proof.candidateOid} or /retry green`,
    };
  }

  const delivered = await runtime.store.harness.signal(
    entry.taskId,
    promoteRequest,
    proofId,
    { candidateOid: oid },
    BACKGROUND_CONTEXT,
  );
  return { notice: `promote ${delivered} for ${job.jobId} proof ${proofId}` };
}

/**
 * `/retry red|green [--note ...]` delivers the stage-retry signal and nothing
 * else: no attempt, no phase, no task, no Git. The workflow owns the new attempt
 * and the directory it runs in. A retry is never pre-authorized: only a
 * `needs_human` job is waiting on the key, so any other phase is a refusal that
 * names the phase. A GREEN retry also needs the *last* attempt to be GREEN: a RED
 * retry drops the approved spec commit, so re-running GREEN after one would be a
 * request the workflow must refuse (no approved spec) — refused here instead.
 */
async function retry(
  stage: RetryStage,
  note: string | undefined,
  runtime: CommandRuntime,
): Promise<CommandResult> {
  const entry = await runtime.store.currentJob();
  if (entry === undefined) return { notice: "no live job to retry" };

  const job = entry.job;
  if (job.phase !== "needs_human") {
    return { notice: withRecovery(`job ${job.jobId} is ${job.phase}; /retry waits for a needs_human job`, job) };
  }

  if (stage === "green" && !job.attempts.some((attempt) => attempt.stage === "green")) {
    return { notice: withRecovery(`job ${job.jobId} has no GREEN attempt to retry`, job) };
  }

  const lastAttempt = job.attempts.at(-1);
  if (lastAttempt === undefined) return { notice: `job ${job.jobId} has no attempt to retry` };

  // Only the latest attempt's stage is retryable: a RED retry after a failed
  // proof superseded the approved spec, so GREEN has nothing left to run against
  // and the workflow would reject the signal, spending the key for good.
  if (stage === "green" && lastAttempt.stage !== "green") {
    return {
      notice: withRecovery(
        `job ${job.jobId} has no approved spec: the RED retry superseded it; /approve again after the new capture`,
        job,
      ),
    };
  }

  const delivered = await runtime.store.harness.signal(
    entry.taskId,
    stageRetry,
    lastAttempt.taskId,
    note === undefined ? { stage } : { stage, note },
    BACKGROUND_CONTEXT,
  );
  return { notice: `retry ${delivered} for ${job.jobId} attempt ${lastAttempt.taskId}` };
}

/**
 * `/abort` asks the harness to abort the job task; pi-durable marks it, aborts the
 * stage children it owns, then runs `JobTask.abort`. Nothing durable is written
 * here, no phase included: the workflow's abort handler owns that.
 */
async function abort(runtime: CommandRuntime): Promise<CommandResult> {
  const entry = await runtime.store.currentJob();
  if (entry === undefined) return { notice: "no live job to abort" };

  const result = await runtime.store.harness.abortTask(entry.taskId, BACKGROUND_CONTEXT);
  return { notice: `abort ${result} for job ${entry.job.jobId}` };
}

export type EditorRoute =
  | { readonly kind: "command"; readonly result: CommandResult }
  | { readonly kind: "plan"; readonly reply: string }
  | { readonly kind: "empty" };

export interface EditorHandlers {
  dispatch(command: HostCommand): Promise<CommandResult>;
  /** The only handler that may submit text to a model. */
  submitPlan(text: string): Promise<string>;
}

/**
 * The single editor-submit branch. A command is awaited by the dispatcher and
 * returns without touching `submitPlan`; only non-command text reaches it.
 */
export async function routeEditorText(text: string, handlers: EditorHandlers): Promise<EditorRoute> {
  const parsed = parseCommand(text);
  if (parsed.kind === "text") {
    if (parsed.text.length === 0) return { kind: "empty" };
    return { kind: "plan", reply: await handlers.submitPlan(parsed.text) };
  }
  return { kind: "command", result: await handlers.dispatch(parsed) };
}

export function describeError(error: unknown): string {
  return formatEspecError(error);
}

/** The one-line recovery advice a parked reason carries, if the workflow wrote one. */
function reasonRecovery(reason: string | undefined): string | undefined {
  const marker = "recovery: ";
  if (reason === undefined) return undefined;
  const index = reason.indexOf(marker);
  return index === -1 ? undefined : reason.slice(index);
}

/** Append actionable guidance to a refusal for the job's current phase. */
function withRecovery(notice: string, job: Job): string {
  const explicit = reasonRecovery(job.reason);
  if (explicit !== undefined) return `${notice}; ${explicit}`;
  switch (job.phase) {
    case "awaiting_spec":
      return `${notice}; recovery: /approve`;
    case "needs_human":
      return `${notice}; recovery: /retry red or /retry green, or /abort`;
    case "proved":
      return `${notice}; recovery: /promote or /abort`;
    case "red":
    case "green":
    case "proving":
      return `${notice}; recovery: wait for the phase to change, or /abort`;
    default:
      return notice;
  }
}
