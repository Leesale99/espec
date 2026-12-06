/**
 * Prompt assembly and agent conversation wiring (MVP.md §11). This module knows
 * nothing about phases, jobs, signals, or Git: it turns a prompt into a model
 * answer and exposes the same work behind `AgentRunner` so operations can be
 * driven with a fake agent in tests.
 *
 * The default runner is durable. It creates an `espec.agent` child task for the
 * turn; that task owns a conversation, submits the prompt with
 * `notify: { taskId, key }`, and sleeps on `SubmissionSettled`. The calling stage
 * task waits for the child's terminal receipt. A crash while the child sleeps is
 * just a pending child: reopen resumes it, and the stage task finds the same
 * child through a task-scoped document.
 */

/** The default per-turn deadline lives with the config defaults; re-exported for callers. */
export { AGENT_TIMEOUT_MS } from "../../config.ts";

export type {
  AgentRole,
  AgentModel,
  AgentRequest,
  AgentResult,
  AgentTaskRuntime,
  AgentRunContext,
  AgentRunner,
  ConversationAgentRequest,
  ConversationAgent,
  AgentRunnerOptions,
} from "./types.ts";
export { parseModel } from "./types.ts";
export type { PromptContext, PlanPromptTurn } from "./prompt.ts";
export { loadPrompt, renderPrompt, buildRedPrompt, buildGreenPrompt, buildPlanPrompt } from "./prompt.ts";
export { AgentChildDoc, AgentTask } from "./task.ts";
export type { AgentTaskInput, AgentTaskResult } from "./task.ts";
export { createDurableAgentRunner } from "./durable.ts";
export { createConversationAgent } from "./conversation.ts";
