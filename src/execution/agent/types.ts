/**
 * The agent module's vocabulary: roles, requests, results, the swappable
 * `AgentRunner` seam, and the per-turn deadline option. Types and one small
 * parser only — the durable runner, the plan conversation, and prompt assembly
 * are separate files. Operations and runtime depend on this surface through the
 * module barrel.
 */
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { TaskRuntime } from "@earendil-works/pi-durable";

import { ERROR_CODES, EspecError } from "../../domain/errors.ts";

/** The two stage roles plus the plan conversation (MVP.md §2: RED, GREEN, plan). */
export type AgentRole = "red" | "green" | "plan";

export interface AgentModel {
  readonly provider: string;
  readonly modelId: string;
}

export interface AgentRequest {
  readonly role: AgentRole;
  readonly prompt: string;
  /** The stage directory, never the project root. */
  readonly cwd: string;
  readonly model: AgentModel;
}

export interface AgentResult {
  readonly output: string;
}

/** Parse the config's `provider/modelId` form into the agent request shape. */
export function parseModel(value: string): AgentModel {
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) {
    throw new EspecError(ERROR_CODES.configInvalid, `"model" must be "provider/modelId", got ${JSON.stringify(value)}`);
  }
  return { provider: value.slice(0, slash), modelId: value.slice(slash + 1) };
}

/** Task surface the default runner needs; the stage task supplies its own runtime. */
export type AgentTaskRuntime = TaskRuntime<JsonValue, { phase: string }, JsonValue, object>;

export interface AgentRunContext {
  readonly runtime: AgentTaskRuntime;
  readonly context: Context;
}

/**
 * The swappable agent seam (MVP.md §11). Tests pass a fake; operations/red.ts
 * receives this as an explicit parameter and never imports a concrete runner.
 */
export interface AgentRunner {
  run(request: AgentRequest, context: AgentRunContext): Promise<AgentResult>;
}

/**
 * A non-task conversation turn, used for the plan view. It runs on the Harness
 * root conversation so the planning transcript is durable and the same model is
 * used as the stages; tests inject a fake instead.
 */
export interface ConversationAgentRequest {
  readonly prompt: string;
  readonly cwd: string;
  readonly model: AgentModel;
}

export type ConversationAgent = (request: ConversationAgentRequest) => Promise<AgentResult>;

/** Deadline for one agent turn, in milliseconds. */
export interface AgentRunnerOptions {
  /** Defaults to `AGENT_TIMEOUT_MS`; a hung turn fails instead of parking the job forever. */
  readonly agentTimeoutMs?: number;
}
