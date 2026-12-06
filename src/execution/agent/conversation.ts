/**
 * The non-task conversation agent used by the plan view: one prompt submitted on
 * the harness root conversation, one answer read back from the transcript, with
 * the same per-turn deadline as a stage turn. `app/` receives this behind the
 * `ConversationAgent` seam; the app module is its only caller.
 */
import { randomUUID } from "node:crypto";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";

import { AGENT_TIMEOUT_MS } from "../../config.ts";
import type { AgentRunnerOptions, ConversationAgent } from "./types.ts";
import { assistantText, oneLine, withDeadline } from "./util.ts";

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
