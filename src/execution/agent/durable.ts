/**
 * The real agent runner: create (or find) an `espec.agent` child of the calling
 * stage task, wait for its terminal receipt, and return its answer. The child id
 * is stored in a task-scoped document in the same commit that creates the child,
 * so a rerun after a crash reuses the same agent turn. Runtime and the stage
 * tasks depend on `createDurableAgentRunner` through the module barrel.
 */
import type { SettledTask, TaskId } from "@earendil-works/pi-durable";

import { AGENT_TIMEOUT_MS } from "../../config.ts";
import { AgentChildDoc, AgentTask, type AgentTaskResult } from "./task.ts";
import type { AgentRunner, AgentRunnerOptions } from "./types.ts";
import { oneLine, withDeadline } from "./util.ts";

/**
 * The real agent runner: create (or find) an `espec.agent` child of the calling
 * stage task, wait for its terminal receipt, and return its answer. The child id
 * is stored in a task-scoped document in the same commit that creates the child,
 * so a rerun after a crash reuses the same agent turn.
 */
export function createDurableAgentRunner(opts: AgentRunnerOptions = {}): AgentRunner {
  const timeoutMs = opts.agentTimeoutMs ?? AGENT_TIMEOUT_MS;
  return {
    async run(request, { runtime, context }) {
      const key = request.role;
      let slot = await runtime.snapshot(AgentChildDoc, runtime.taskId, key, context);
      let childId = slot?.taskId;

      if (childId === undefined || childId === 0) {
        await runtime.commit(async (tx) => {
          const draft = await tx.doc(AgentChildDoc, runtime.taskId, key, key);
          if (draft.taskId !== 0) return undefined;

          const created = await tx.createTask(
            AgentTask,
            {
              requestId: `espec:agent:${String(runtime.taskId)}:${key}`,
              role: request.role,
              prompt: request.prompt,
              cwd: request.cwd,
              model: request.model,
            },
            { ownership: { kind: "task", taskId: runtime.taskId } },
          );
          draft.taskId = created as number;
          return undefined;
        }, context);

        slot = await runtime.snapshot(AgentChildDoc, runtime.taskId, key, context);
        childId = slot?.taskId;
      }

      if (childId === undefined || childId === 0) {
        throw new Error("could not create the agent child task");
      }

      const settled: SettledTask<AgentTaskResult> = await withDeadline(
        runtime.waitForTask(childId as TaskId<AgentTaskResult>, context),
        timeoutMs,
        `agent turn timed out after ${String(timeoutMs)}ms: ${request.role} task ${String(childId)} did not settle`,
      );
      const outcome = settled.state.outcome;
      if (outcome.status !== "completed") {
        const detail =
          outcome.status === "failed"
            ? outcome.error.message
            : outcome.status === "aborted"
              ? "aborted"
              : outcome.status === "faulted"
                ? outcome.error.message
                : outcome.reason;
        throw new Error(oneLine(`agent turn ended ${outcome.status}: ${detail}`));
      }

      return { output: outcome.result.output };
    },
  };
}
