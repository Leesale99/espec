/**
 * The GREEN stage procedure (MVP.md §2, §4, §11): materialize the baseline
 * without the spec paths, then run the GREEN agent.
 *
 * `checks.green` is deliberately absent — it is post-mvp (MVP.md §4) and adding
 * it is a design change, not an implementation detail. There is no capture, no
 * phase write, no signal and no Job knowledge: the workflow owns all of those
 * and this module only returns results. The pieces are separate functions so
 * the durable GREEN stage task can checkpoint between them: a crash after the
 * agent keeps the stage directory.
 *
 * Removing the spec paths is an affordance, not a boundary (MVP.md §1): no spec
 * content survives in the stage dir, but the agent could still read the repo.
 */
import { rm } from "node:fs/promises";

import type { AgentModel, AgentRunContext, AgentRunner } from "../execution/agent/index.ts";
import { materialize } from "../git/materialize.ts";

export interface GreenStageResult {
  readonly agentOutput: string;
}

export interface GreenStageLocation {
  readonly projectDir: string;
  readonly stageDir: string;
  readonly baselineOid: string;
  readonly specPaths: readonly string[];
  /**
   * Accepted for the same step shape as the other stages; GREEN runs no checks
   * and materialize has no abort seam yet, so neither is consumed here today.
   */
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface GreenAgentStep extends GreenStageLocation {
  readonly agent: AgentRunner;
  readonly agentContext: AgentRunContext;
  readonly prompt: string;
  readonly model: AgentModel;
}

/** Fresh stage dir, baseline tree extracted, then the spec paths deleted. */
export async function materializeGreenStage(step: GreenStageLocation): Promise<void> {
  await rm(step.stageDir, { recursive: true, force: true });
  await materialize(step.baselineOid, step.stageDir, { minus: step.specPaths, repo: step.projectDir });
}

/** Run the GREEN agent with `cwd` = the stage dir and return its final text. */
export async function runGreenAgent(step: GreenAgentStep): Promise<string> {
  const result = await step.agent.run(
    { role: "green", prompt: step.prompt, cwd: step.stageDir, model: step.model },
    step.agentContext,
  );
  return result.output;
}

/** Convenience for callers without checkpointing; the stage task uses the steps. */
export async function runGreenStage(
  step: GreenStageLocation & {
    readonly agent: AgentRunner;
    readonly agentContext: AgentRunContext;
    readonly greenPrompt: string;
    readonly model: AgentModel;
  },
): Promise<GreenStageResult> {
  await materializeGreenStage(step);
  const agentOutput = await runGreenAgent({ ...step, prompt: step.greenPrompt });
  return { agentOutput };
}
