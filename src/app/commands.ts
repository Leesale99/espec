/**
 * Host commands (MVP.md §6): the operator's intent, never lifecycle authority.
 * A command may request a `Plan` commit from the workflow (the workflow owns the
 * plan commit), ask the workflow to start a job, or deliver the spec-approval
 * signal. It never writes durable records, a phase, or a ref, runs no Git, and
 * constructs no proof. It never submits text to a model either.
 *
 * `parseCommand()` is pure. `routeEditorText()` is the one structural branch:
 * non-command text is the only input that reaches a model, and every command is
 * dispatched without a submit call. Tests inject a spy submitter to assert that.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import type { EspecConfig } from "../config.ts";
import { EspecError } from "../domain/errors.ts";
import type { Plan } from "../domain/models.ts";
import type { AgentRunner } from "../execution/agent.ts";
import type { Store } from "../runtime/store.ts";
import { startJob, type StartedJob } from "../workflow/job.ts";
import { commitPlan } from "../workflow/plan.ts";
import { specApproval } from "../workflow/signals.ts";
import { latestPlanAttempt, type PlanTurn } from "./views/plan.ts";

export type ParsedCommand =
  | { readonly kind: "commit-plan"; readonly goal: string }
  | { readonly kind: "start"; readonly planId?: string }
  | { readonly kind: "approve"; readonly specCommitOid?: string }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "text"; readonly text: string };

export type HostCommand = Exclude<ParsedCommand, { readonly kind: "text" }>;

const USAGE = {
  commitPlan: "usage: /commit plan <goal ...>",
  start: "usage: /start [planId]",
  approve: "usage: /approve [specCommitOid]",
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

  const attempt = latestPlanAttempt(entry.job);
  if (attempt === undefined) return { notice: `job ${entry.job.jobId} has no RED attempt yet` };

  const oid = specCommitOid ?? attempt.capturedOid;
  if (oid === undefined) {
    return { notice: `job ${entry.job.jobId} has not captured a spec commit yet` };
  }

  const delivered = await runtime.store.harness.signal(
    entry.taskId,
    specApproval,
    attempt.taskId,
    { specCommitOid: oid },
    BACKGROUND_CONTEXT,
  );
  return {
    notice: `spec approval ${delivered} for ${entry.job.jobId} attempt ${attempt.taskId}`,
  };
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
  if (error instanceof EspecError) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}
