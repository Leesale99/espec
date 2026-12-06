/**
 * The RED stage procedure (MVP.md §2, §11): materialize the baseline, run the
 * RED agent, then run `checks.red`.
 *
 * No capture, no phase write, no signal, no Job document. The workflow owns all
 * of those; this module returns results. The pieces are separate functions so
 * the durable `espec.red` stage task can checkpoint between them: a crash after
 * the agent does not discard the stage directory, and a crash during checks
 * reruns only the checks.
 */
import { rm } from "node:fs/promises";

import type { CheckResult } from "../execution/checks.ts";
import { runChecks } from "../execution/checks.ts";
import type { AgentModel, AgentRunContext, AgentRunner } from "../execution/agent/index.ts";
import { materialize } from "../git/materialize.ts";

export interface RedStageResult {
  readonly agentOutput: string;
  readonly checks: CheckResult[];
}

export interface RedStageLocation {
  readonly projectDir: string;
  readonly stageDir: string;
  readonly baselineOid: string;
  /**
   * Aborting stops the stage; today only the checks consume it (materialize has
   * no abort seam yet), but every step shares the shape so the stage task can
   * pass one signal to all of them.
   */
  readonly signal?: AbortSignal;
  /** Deadline per `checks.red` argv in milliseconds; ignored by materialize. */
  readonly timeoutMs?: number;
}

export interface RedAgentStep extends RedStageLocation {
  readonly agent: AgentRunner;
  readonly agentContext: AgentRunContext;
  readonly prompt: string;
  readonly model: AgentModel;
}

export interface RedChecksStep {
  readonly stageDir: string;
  readonly checks: readonly (readonly string[])[];
  readonly logDir: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

/** Start from a fresh stage dir, then extract the baseline tree into it. */
export async function materializeRedStage(step: RedStageLocation): Promise<void> {
  await rm(step.stageDir, { recursive: true, force: true });
  await materialize(step.baselineOid, step.stageDir, { repo: step.projectDir });
}

/** Run the RED agent with `cwd` = the stage dir and return its final text. */
export async function runRedAgent(step: RedAgentStep): Promise<string> {
  const result = await step.agent.run(
    { role: "red", prompt: step.prompt, cwd: step.stageDir, model: step.model },
    step.agentContext,
  );
  return result.output;
}

/** Run `checks.red` in the stage dir, one log per check, exit codes recorded. */
export async function runRedChecks(step: RedChecksStep): Promise<CheckResult[]> {
  return runChecks(step.stageDir, step.checks, step.logDir, {
    ...(step.signal === undefined ? {} : { signal: step.signal }),
    ...(step.timeoutMs === undefined ? {} : { timeoutMs: step.timeoutMs }),
  });
}

/** Convenience for callers without checkpointing; the stage task uses the steps. */
export async function runRedStage(
  step: RedStageLocation & {
    readonly checks: readonly (readonly string[])[];
    readonly logDir: string;
    readonly agent: AgentRunner;
    readonly agentContext: AgentRunContext;
    readonly redPrompt: string;
    readonly model: AgentModel;
  },
): Promise<RedStageResult> {
  await materializeRedStage(step);
  const agentOutput = await runRedAgent({ ...step, prompt: step.redPrompt });
  const checks = await runRedChecks(step);
  return { agentOutput, checks };
}
