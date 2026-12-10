/**
 * The audit boundary — one `ToolAudit` entry per phase tool call, journaled in the phase conversation that made it, plus
 * the `beforeTool` gate that refuses a tool the role pack does not include.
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
