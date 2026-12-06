/**
 * `espec.agent`: the task that owns one agent turn. It creates a task-owned
 * conversation, submits the prompt once, and sleeps on `SubmissionSettled`; the
 * answer text is the task result. The child id is recorded in `AgentChildDoc` so
 * a rerun after a crash reuses the same conversation instead of asking again.
 * Only the durable runner (`durable.ts`) creates this task.
 */
import {
  configure,
  defineDocFamily,
  defineTask,
  SubmissionSettled,
  type ConversationId,
} from "@earendil-works/pi-durable";

import type { AgentModel, AgentRole } from "./types.ts";
import { assistantText, oneLine } from "./util.ts";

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
