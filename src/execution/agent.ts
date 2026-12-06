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
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  configure,
  defineDocFamily,
  defineTask,
  SubmissionSettled,
  type ConversationId,
  type EntryRecord,
  type Harness,
  type SettledTask,
  type TaskId,
  type TaskRuntime,
} from "@earendil-works/pi-durable";

import { AGENT_TIMEOUT_MS } from "../config.ts";
import { ERROR_CODES, EspecError } from "../domain/errors.ts";

/** The default per-turn deadline lives with the config defaults; re-exported for callers. */
export { AGENT_TIMEOUT_MS } from "../config.ts";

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

export interface PromptContext {
  readonly planId: string;
  readonly rev: number;
  readonly goal: string;
  readonly body: string;
  readonly baselineOid: string;
  readonly specPaths: readonly string[];
}

/** Read a configured prompt file, relative to the project root and contained by it. */
export function loadPrompt(projectDir: string, path: string): string {
  const full = containedPromptPath(projectDir, path);
  try {
    return readFileSync(full, "utf8");
  } catch (error) {
    throw new EspecError(
      ERROR_CODES.configInvalid,
      `cannot read prompt ${full}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

/**
 * Resolve a config-supplied prompt path and refuse one that leaves the project.
 * The lexical check covers `..` and absolute paths; the realpath check covers a
 * symlink inside the project that points outside it. Either way the violation is
 * `CONFIG_INVALID`, because a prompt is config, not a traversal vector.
 */
function containedPromptPath(projectDir: string, path: string): string {
  const root = resolve(projectDir);
  const full = resolve(root, path);
  if (escapes(root, full)) {
    throw new EspecError(
      ERROR_CODES.configInvalid,
      `prompt ${JSON.stringify(path)} escapes the project directory ${root}`,
    );
  }

  const realRoot = canonical(root) ?? root;
  const realFull = canonical(full);
  if (realFull !== undefined && escapes(realRoot, realFull)) {
    throw new EspecError(
      ERROR_CODES.configInvalid,
      `prompt ${JSON.stringify(path)} resolves to ${realFull}, outside the project directory ${realRoot}`,
    );
  }
  return full;
}

/** True when `target` is `root` or below it; `root` must already be absolute. */
function escapes(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function canonical(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    // A missing path is readFileSync's error to report, with the path in it.
    return undefined;
  }
}

/** Replace `{{name}}` placeholders; unknown placeholders are left untouched. */
export function renderPrompt(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name: string) => values[name] ?? match);
}

function promptValues(context: PromptContext, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return {
    planId: context.planId,
    rev: String(context.rev),
    goal: context.goal,
    body: context.body,
    baselineOid: context.baselineOid,
    specPaths: context.specPaths.join(", "),
    ...extra,
  };
}

export function buildRedPrompt(template: string, context: PromptContext, stageDir?: string): string {
  return renderPrompt(template, promptValues(context, stageDir === undefined ? {} : { stageDir }));
}

/** The GREEN template renders from the same values; the stage holds no spec files. */
export function buildGreenPrompt(template: string, context: PromptContext, stageDir?: string): string {
  return renderPrompt(template, promptValues(context, stageDir === undefined ? {} : { stageDir }));
}

export interface PlanPromptTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** Render the plan template with the transcript so far and the new operator message. */
export function buildPlanPrompt(
  template: string,
  turns: readonly PlanPromptTurn[],
  message: string,
): string {
  const transcript =
    turns.length === 0 ? "(no earlier turns)" : turns.map((turn) => `${turn.role}: ${turn.text}`).join("\n\n");
  return renderPrompt(template, { transcript, message });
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

export function createConversationAgent(
  harness: Harness,
  opts: AgentRunnerOptions = {},
): ConversationAgent {
  const timeoutMs = opts.agentTimeoutMs ?? AGENT_TIMEOUT_MS;
  return async (request) => {
    const conversation = await harness.root(BACKGROUND_CONTEXT);
    await conversation.configure({ model: request.model, cwd: request.cwd }, BACKGROUND_CONTEXT);

    const submission = await conversation.submit(
      {
        type: "input",
        content: request.prompt,
        requestId: `espec:plan:${randomUUID()}`,
      },
      BACKGROUND_CONTEXT,
    );
    const settled = await withDeadline(
      submission.wait(BACKGROUND_CONTEXT),
      timeoutMs,
      `plan agent turn timed out after ${String(timeoutMs)}ms`,
    );
    if (settled.status !== "done") {
      throw new Error(oneLine(`plan conversation ended ${settled.status}: ${settled.reason}`));
    }

    const view = await conversation.context(BACKGROUND_CONTEXT);
    const answer = view.entries.find((entry) => entry.id === settled.answer);
    if (answer === undefined) {
      throw new Error(
        oneLine(
          `plan conversation settled with answer entry ${String(settled.answer)}, which is not in the transcript`,
        ),
      );
    }
    return { output: assistantText(answer) };
  };
}

/* -------------------------------------------------------------------------- */
/* Durable agent child                                                        */
/* -------------------------------------------------------------------------- */

/** Where a stage task remembers the agent child it created for a role. */
export const AgentChildDoc = defineDocFamily<{ taskId: number }, string>({
  kind: "espec.agentChild",
  version: 1,
  scope: "task",
  family: true,
  initial: () => ({ taskId: 0 }),
  checkpointWhen: () => true,
});

const ANSWER_KEY = "answered";

export interface AgentTaskInput {
  readonly requestId: string;
  readonly role: AgentRole;
  readonly prompt: string;
  readonly cwd: string;
  readonly model: AgentModel;
}

export interface AgentTaskResult {
  readonly output: string;
}

type AgentTaskState =
  | { phase: "run"; conversationId?: number }
  | { phase: "wait"; conversationId: number };

/**
 * One agent turn: a task-owned conversation, one input, one answer. The task
 * holds no process while the model runs; `SubmissionSettled` wakes it.
 */
export const AgentTask = defineTask<AgentTaskInput, AgentTaskState, AgentTaskResult>({
  name: "espec.agent",
  version: 1,
  initial: () => ({ phase: "run" }),
  phases: {
    run: async (task, runtime, context) => {
      let conversationId = task.state.checkpoint.conversationId;
      if (conversationId === undefined) {
        await runtime.commit(async (tx) => {
          const conversation = await tx.createConversation({
            ownership: { kind: "task", taskId: task.id },
          });
          await configure(tx, conversation.id, { model: task.input.model, cwd: task.input.cwd });
          conversationId = conversation.id as number;
          return { status: "running", checkpoint: { phase: "run", conversationId } };
        }, context);
      }

      const id = conversationId;
      if (id === undefined) {
        throw new Error("espec.agent could not create its conversation");
      }

      const conversation = await runtime.conversation(id as ConversationId, context);
      if (conversation === undefined) {
        throw new Error(`espec.agent conversation ${String(id)} is missing`);
      }
      await conversation.submit(
        {
          type: "input",
          content: task.input.prompt,
          requestId: task.input.requestId,
          notify: { taskId: task.id, key: ANSWER_KEY },
        },
        context,
      );

      await runtime.commit(
        () => ({
          status: "sleeping",
          signals: [SubmissionSettled.key(ANSWER_KEY)],
          checkpoint: { phase: "wait", conversationId: id },
        }),
        context,
      );
    },
    wait: async (task, runtime, context) => {
      const state = await runtime.readSignal(SubmissionSettled, ANSWER_KEY, context);
      if (state?.kind !== "value") {
        throw new Error("espec.agent woke without a settled submission");
      }

      const settled = state.value;
      if (settled.status !== "done" || !("answer" in settled) || settled.answer === undefined) {
        const reason = settled.status === "unanswered" ? settled.reason : "the submission settled without an answer";
        await runtime.commit(
          () => ({ status: "terminal", outcome: { status: "failed", error: { message: reason } } }),
          context,
        );
        return;
      }

      // The answer lives in the conversation this task owns, not in the task's
      // own (parent) conversation, so read that conversation's active context.
      const view = await runtime.context(task.state.checkpoint.conversationId as ConversationId, context);
      const answer = view.entries.find((entry) => entry.id === settled.answer);
      if (answer === undefined) {
        // Never fall back to an earlier assistant entry: that would silently
        // return text from a previous turn as this turn's answer.
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "failed",
              error: {
                message: oneLine(
                  `agent answer entry ${String(settled.answer)} is not in conversation ${String(task.state.checkpoint.conversationId)}`,
                ),
              },
            },
          }),
          context,
        );
        return;
      }
      const output = assistantText(answer);
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "completed", result: { output } } }),
        context,
      );
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** The assistant text of a transcript entry; an agent answer is its text blocks. */
function assistantText(entry: EntryRecord | undefined): string {
  if (entry?.model === undefined) return "";
  const parts: string[] = [];
  for (const message of entry.model) {
    if (message.role !== "assistant") continue;
    for (const content of message.content) {
      if (content.type === "text") parts.push(content.text);
    }
  }
  return parts.join("\n").trim();
}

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

/**
 * Reject with a one-line error once `timeoutMs` elapses, leaving the underlying
 * wait to its own lifecycle (the invocation's signal still ends it). A model turn
 * that never settles therefore fails the stage instead of parking the job.
 */
function withDeadline<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolveWork, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolveWork(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Collapse whitespace so every failure reason this module raises is one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
