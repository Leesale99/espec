/**
 * The audit wrap: journal every phase tool call, and keep the phase inside its role pack.
 *
 * Why: the phase conversations are the only agents allowed to change the worktree, so what a phase called, with
 * which arguments, and what came back has to be durable evidence a human can inspect without trusting the
 * transcript (decision D6's "evidence journaling"). RED's audited writes are the test suite a human approves;
 * GREEN's are the implementation PROVE judges. `wrapTool` decorates whichever implementation of a tool
 * wins in the registry, so reloading a tool never bypasses the audit; the wrapper is pure and never parks
 * (a pi-durable 1.8.0 requirement for wraps). The `beforeTool` hook is the capability boundary: a call to
 * anything outside the phase's sanctioned set is blocked before it records intent, so a role pack cannot be
 * widened by a prompt. The phase's workspace is *not* enforced here — the environment callback resolves
 * `SandboxDoc` per conversation and fails closed.
 *
 * Hook decisions and crash reruns: the boundary decision is a pure function of the call's tool name, so a
 * hook rerun after a crash reaches the same answer and needs no `memo()`. A future decision that reads
 * anything mutable (an approval, a budget) must memo it; the engine reruns hooks.
 *
 * Continuations for GREEN's self-verification loop are deliberately *not* landed here. `onYield` would let
 * this context-zone hook keep a run going, but the stopping rule for that loop is policy — the phase task's
 * attempt budget — and policy lives in `workflow/`, which `context/` may not import. A continuation that
 * ignores the budget would loop forever; one that reads it would cross the zone boundary. GREEN's loop is
 * therefore the agent's own capability calls against `run_tests` (D6), bounded by the phase task's attempt
 * budget, with PROVE as the authoritative gate. This file stays journaling + boundary only.
 *
 * Depends on: pi-durable's tool/wrap/hook DSL and the state barrel's `ToolAudit` entry token.
 * Consumers: the RED and GREEN role packs, which apply the wrap to each of their tools.
 */
import {
  ToolTask,
  hook,
  wrapTool,
  type HookRegistration,
  type JsonObject,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
  type Wrap,
} from "@earendil-works/pi-durable";
import { ToolAudit } from "../state/index.ts";

/** Longest one-line output excerpt an audit entry keeps; the full result stays in the transcript. */
const SUMMARY_LIMIT = 240;

/** Whether a tool's return value is a park (no result fields) rather than a result. */
function isPark(value: ToolExecutionResult | ToolPark): value is ToolPark {
  return (value as { kind?: string }).kind !== undefined;
}

/** The first non-empty line of a result's model output, bounded; an error with no text is named as one. */
function outcomeSummary(result: ToolExecutionResult): string {
  const text = (result.output ?? [])
    .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
    .join("\n")
    .trim();
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  if (line === "") return result.isError === true ? "error (no output)" : "ok (no output)";
  return line.length > SUMMARY_LIMIT ? `${line.slice(0, SUMMARY_LIMIT)}…` : line;
}

/** An error a tool threw, as one bounded line. */
function errorSummary(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const line = message.split("\n").find((candidate) => candidate.trim() !== "") ?? "error";
  return line.length > SUMMARY_LIMIT ? `${line.slice(0, SUMMARY_LIMIT)}…` : line;
}

/**
 * Wrap one tool so every invocation and outcome is journaled in the phase conversation.
 *
 * A park passes through unchanged: a wrapper may not park on its own, and a parked tool reruns `execute()`,
 * so journaling belongs to the attempt that actually produced a result.
 */
export function auditTool<Tool extends ToolRegistration>(tool: Tool, phase: string): Wrap<Tool> {
  return wrapTool(tool, (base) => ({
    ...base,
    execute: async (args, api, context) => {
      const at = api.now();
      const journal = async (outcome: { isError: boolean; summary: string }): Promise<void> => {
        await api.commit(
          (tx) =>
            tx.appendEntry(ToolAudit, api.conversationId, {
              data: {
                phase,
                tool: base.name,
                callId: api.callId,
                arguments: args as unknown as JsonObject,
                outcome,
                at,
              },
            }),
          context,
        );
      };

      let result: ToolExecutionResult | ToolPark;
      try {
        result = await base.execute(args, api, context);
      } catch (error) {
        // A throwing tool leaves no result; the audit records the failure before the engine turns it into one.
        await journal({ isError: true, summary: errorSummary(error) });
        throw error;
      }
      if (isPark(result)) return result;
      await journal({ isError: result.isError === true, summary: outcomeSummary(result) });
      return result;
    },
  }));
}

/**
 * The `beforeTool` boundary for one role pack: only `allowed` tool names may run in this conversation.
 *
 * Stored as a `HookRegistration` so a role pack selects it with the rest of its capabilities. One call is one
 * pure name check; the first block stops the hook chain and the tool task settles `blocked` without executing.
 */
export function auditBoundary(phase: string, allowed: readonly string[]): HookRegistration {
  const sanctioned = new Set(allowed);
  const names = [...sanctioned].join(", ");
  return hook(ToolTask, {
    beforeTool(call) {
      if (sanctioned.has(call.name)) return undefined;
      return { block: `The ${phase} phase may call only these tools: ${names}. "${call.name}" is outside its role pack.` };
    },
  });
}
