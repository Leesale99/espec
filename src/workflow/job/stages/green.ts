/**
 * The GREEN stage child task: materialize the stage tree without the specs, run
 * the agent, and settle. No `checks.green` (post-mvp), no capture, no phase, no
 * `Job` document.
 */
import { defineTask, type TaskRuntime } from "@earendil-works/pi-durable";

import type { AgentModel } from "../../../execution/agent/index.ts";
import {
  materializeGreenStage,
  runGreenAgent,
  type GreenStageResult,
} from "../../../operations/green.ts";
import { runtimeAgents } from "../runtime.ts";
import { agentContext } from "./context.ts";

/** Installed by this task; `espec.green` is the kind the lifecycle waits on. */
export const GREEN_STAGE_TASK_KIND = "espec.green";

export interface GreenStageInput {
  readonly baselineOid: string;
  readonly projectDir: string;
  readonly stageDir: string;
  readonly specPaths: string[];
  readonly greenPrompt: string;
  readonly model: AgentModel;
}

export type GreenStageState =
  | { phase: "materialize" }
  | { phase: "agent" }
  | { phase: "completed"; agentOutput: string };

export type GreenStageRuntime = TaskRuntime<GreenStageInput, GreenStageState, GreenStageResult, object>;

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
