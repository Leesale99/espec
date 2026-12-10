/**
 * The environment callback — a conversation's committed `SandboxDoc` resolved through the job backend, or nothing.
 *
 * What: `sandboxEnv(backend)` returns the `HarnessOptions.env` callback: it reads the calling conversation's latest
 * `SandboxDoc` and, when the document carries a workspace reference, asks the job backend to build that reference's
 * `ExecutionEnv`; with no document or a null reference it returns `undefined`.
 * Why: a phase's tools and checks must run where the backend provisioned the work — RED's `/spec`, GREEN's `/src`,
 * PROVE's union view — and nowhere ambient. Failing closed is the contract (R-7.9): no sandbox document means no
 * environment, so every tool and check refuses instead of inventing a workspace, and the callback never runs on the
 * Session line for the journal itself. Under D23 the build goes through the backend's `envFor(ref)`, so host path
 * scoping and the post-MVP sandbox mounts stay one seam and this file never names git, a shell, or a directory.
 * Depends on: pi-durable's `HarnessOptions` type, the state barrel (`SandboxDoc`, the `JobBackend` port). Consumers:
 * `composition/main.ts` (passes it to `Harness.open`) and the composition suite.
 */
import type { HarnessOptions } from "@earendil-works/pi-durable";
import { SandboxDoc, type JobBackend } from "../state/index.ts";

/** The engine's environment builder, exactly as `HarnessOptions.env` declares it. */
export type EspecEnv = NonNullable<HarnessOptions["env"]>;

/**
 * Build the session's env callback around one job backend.
 *
 * The callback is async because the engine allows it: the document read is a committed snapshot, and the environment is
 * built only when the read named a reference the backend can resolve.
 */
export function sandboxEnv(backend: JobBackend): EspecEnv {
	return async (target, context) => {
		const sandbox = await target.read.snapshot(SandboxDoc, target.conversationId, context);
		if (sandbox?.ref === null || sandbox?.ref === undefined) return undefined;
		return backend.envFor(sandbox.ref);
	};
}
