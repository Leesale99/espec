/**
 * The agent run context both stage tasks hand to `execution/agent/`: the
 * task runtime plus the phase context, seen as the durable agent task's runtime.
 *
 * The runtime parameter is generic in the stage's input/state/result so this
 * helper never imports back into the two stage modules (no cycle inside `job/`).
 */
import type { Context } from "@earendil-works/chord/context";
import type { TaskRuntime } from "@earendil-works/pi-durable";

import type { AgentRunContext, AgentTaskRuntime } from "../../../execution/agent/index.ts";

export function agentContext<Input, State, Result>(
  runtime: TaskRuntime<Input, State, Result, object>,
  context: Context,
): AgentRunContext {
  return { runtime: runtime as unknown as AgentTaskRuntime, context };
}
