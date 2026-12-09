/**
 * The audit boundary — one `ToolAudit` entry per phase tool call, journaled in the phase conversation that made it.
 *
 * What: `auditTool(phase, tool)` wraps a tool so a completed or failed execution appends a `ToolAudit` entry through
 * the call's own commit; `boundaryHook(phase, allowed)` is the `beforeTool` gate that refuses a tool the role pack does
 * not include. `auditWraps(phase, tools)` builds the `wrapTool` declarations an extension installs.
 * Why: a phase's tools are the only place a model changes the workspace, so what it called, with which arguments, and
 * what came back is evidence a human can inspect without trusting prose (D12 keeps the arguments verbatim in the MVP).
 * The boundary hook is example 44's gate shape without a human in the MVP path: the pack itself is the allowlist, so an
 * unaudited mutating tool cannot exist in a phase conversation. Auditing through `api.commit` writes only inside a
 * commit, and the entry lands in `api.conversationId` — the phase conversation — so the evidence rides the transcript
 * it describes.
 * Depends on: the state barrel's `ToolAudit` entry, pi-durable's tool/extension/hook DSL. Consumers: the role packs
 * (`role-pack-red.ts` now, `role-pack-green.ts` in Phase 4) and the guard suite.
 */
import {
	ToolTask,
	hook,
	wrapTool,
	type HookRegistration,
	type JsonObject,
	type ToolExecutionResult,
	type ToolRegistration,
	type Wrap,
} from "@earendil-works/pi-durable";
import { ToolAudit } from "../state/index.ts";
import type { Context } from "./sections.ts";

/** A tool call's outcome, in the shape the audit entry records. */
type AuditOutcome = { isError: boolean; summary: string };

/** A one-line, bounded excerpt of a tool result for the audit entry. */
function summarize(content: ToolExecutionResult["output"]): string {
	if (content === undefined) return "";
	const text = content
		.map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
	return text.length <= 240 ? text : `${text.slice(0, 237)}...`;
}

/** Journal one audit entry in the call's conversation; a tool call's own commit, never a separate write. */
async function journal(
	phase: string,
	tool: string,
	callId: string,
	args: unknown,
	api: Parameters<ToolRegistration["execute"]>[1],
	context: Context,
	outcome: AuditOutcome,
): Promise<void> {
	await api.commit(
		async (tx) => {
			await tx.appendEntry(ToolAudit, api.conversationId, {
				data: {
					phase,
					tool,
					callId,
					arguments: args as JsonObject,
					outcome,
					at: api.now(),
				},
			});
		},
		context,
	);
}

/** Wrap one tool so every execution — success or throw — leaves exactly one `ToolAudit` entry. */
export function auditTool(phase: string, tool: ToolRegistration): ToolRegistration {
	return {
		...tool,
		execute: async (args, api, context) => {
			try {
				const result = await tool.execute(args, api, context);
				// A park is not a result: the call runs again on wake, and that execution journals once.
				if (result.kind === undefined) {
					await journal(phase, tool.name, api.callId, args, api, context, {
						isError: result.isError === true,
						summary: summarize(result.output),
					});
				}
				return result;
			} catch (error) {
				const code =
					typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
						? `${error.code}: `
						: "";
				await journal(phase, tool.name, api.callId, args, api, context, {
					isError: true,
					summary: `${code}${error instanceof Error ? error.message : String(error)}`,
				});
				throw error;
			}
		},
	};
}

/** The `wrapTool` declarations for every tool of one role pack. */
export function auditWraps(phase: string, tools: readonly ToolRegistration[]): Wrap<ToolRegistration>[] {
	return tools.map((tool) => wrapTool(tool, (base) => auditTool(phase, base)));
}

/** The `beforeTool` boundary: a role pack's conversation executes only the tools the pack declares. */
export function boundaryHook(phase: string, allowed: readonly string[]): HookRegistration {
	return hook(ToolTask, {
		beforeTool: (call) =>
			allowed.includes(call.name)
				? undefined
				: { block: `${phase} may not call ${call.name}: it is not part of the role pack` },
	});
}
