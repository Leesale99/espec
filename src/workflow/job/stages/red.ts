/**
 * The RED stage child task: materialize the stage tree, run the agent, run
 * `checks.red`, and settle. It never touches the `Job` document, a phase, or a
 * signal.
 */
import { join } from "node:path";

import { defineTask, type TaskRuntime } from "@earendil-works/pi-durable";

import { CHECK_TIMEOUT_MS } from "../../../config.ts";
import type { AgentModel } from "../../../execution/agent/index.ts";
import {
  materializeRedStage,
  runRedAgent,
  runRedChecks,
  type RedStageResult,
} from "../../../operations/red.ts";
import { runtimeAgents, runtimeConfig } from "../runtime.ts";
import { agentContext } from "./context.ts";

/** Installed by this task; `espec.red` is the kind the lifecycle waits on. */
export const RED_STAGE_TASK_KIND = "espec.red";

export interface RedStageInput {
  readonly baselineOid: string;
  readonly projectDir: string;
  readonly stageDir: string;
  readonly specPaths: string[];
  readonly checks: string[][];
  readonly redPrompt: string;
  readonly model: AgentModel;
}

export type RedStageState =
  | { phase: "materialize" }
  | { phase: "agent" }
  | { phase: "checks"; agentOutput: string };

export type RedStageRuntime = TaskRuntime<RedStageInput, RedStageState, RedStageResult, object>;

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
