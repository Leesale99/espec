/**
 * The environment callback — a conversation's committed `SandboxDoc` resolved through the job backend. With no sandbox
 * it returns nothing, so every tool and check fails closed instead of running somewhere ambient.
 */
import type { HarnessOptions } from "@earendil-works/pi-durable";
import { SandboxDoc, type JobBackend } from "../state/index.ts";

/**
 * Build the session's env callback around one job backend (D23): the document read is a committed snapshot, and the
 * environment exists only when the read named a reference the backend can resolve.
 */
export function sandboxEnv(backend: JobBackend): NonNullable<HarnessOptions["env"]> {
	return async (target, context) => {
		const sandbox = await target.read.snapshot(SandboxDoc, target.conversationId, context);
		if (sandbox?.ref === null || sandbox?.ref === undefined) return undefined;
		return backend.envFor(sandbox.ref);
	};
}
