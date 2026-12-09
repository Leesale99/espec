/**
 * A test-only `JobBackend` that provisions no git: one temporary directory per plan and a plain Node environment.
 *
 * Why: the durable-mechanics suites drive RED's conversation, prompt, capture child and retry without caring which
 * workspace tier produced them; a fake backend keeps those tests about the engine instead of about worktrees, while the
 * RED slice's host-backend test uses `composition/backend-git.ts` for the real thing. `land`/`verify` fail closed just as
 * the host backend's Phase-3 stubs do, so a test cannot accidentally depend on a landing that does not exist yet.
 * Depends on node's `fs`/`os`/`path`, pi-durable's `NodeExecutionEnv`, and the state barrel's `JobBackend` port. Used by:
 * `tests/helpers/plan.ts` (the default registry backend) and the phase suites that do not need real worktrees; the PROVE
 * and PROMOTE suites use the host backend for the real ones.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
	jobBranch,
	type JobBackend,
	type JobExecutionEnv,
	type JobLandInput,
	type JobLandResult,
	type JobPrepareInput,
	type JobVerifyInput,
	type JobVerifyResult,
	type JobWorkspace,
	type SandboxRef,
} from "../../src/state/index.ts";

/** A fake backend plus the temp root it owns, so a suite can inspect files and remove them afterwards. */
export type TestBackend = JobBackend & {
	/** The directory a plan's fake job lives under. */
	rootFor(planId: string): string;
	/** Remove every temporary directory the backend created. */
	dispose(): void;
};

/** Build a fresh fake backend over its own temp directory. */
export function testBackend(): TestBackend {
	const root = mkdtempSync(join(tmpdir(), "espec-fake-backend-"));
	const jobs = new Map<string, JobWorkspace>();

	function prepareJob(input: JobPrepareInput): Promise<JobWorkspace> {
		const existing = jobs.get(input.planId);
		if (existing !== undefined) return Promise.resolve(existing);
		const job = join(root, input.planId);
		const spec = join(job, "spec");
		const src = join(job, "src");
		const union = join(job, "union");
		for (const path of [spec, src, union]) mkdirSync(path, { recursive: true });
		const workspace: JobWorkspace = {
			planId: input.planId,
			branch: jobBranch(input.planId),
			base: "0".repeat(40),
			spec: { kind: "worktree", path: spec },
			src: { kind: "worktree", path: src },
			union: { kind: "union", path: union, worktrees: [spec, src] },
		};
		jobs.set(input.planId, workspace);
		return Promise.resolve(workspace);
	}

	return {
		name: "test",
		prepareJob,
		envFor(ref: SandboxRef): JobExecutionEnv | undefined {
			if (ref.kind === "sandbox") return undefined;
			return new NodeExecutionEnv({ cwd: ref.path });
		},
		land: (_input: JobLandInput): Promise<JobLandResult> =>
			Promise.reject(new Error("the fake backend never lands; Phase 6 owns the effect")),
		verify: (_input: JobVerifyInput): Promise<JobVerifyResult> =>
			Promise.reject(new Error("the fake backend never verifies; Phase 6 owns the probe")),
		close: (_ref: SandboxRef): Promise<void> => Promise.resolve(),
		rootFor: (planId: string) => join(root, planId),
		dispose: () => rmSync(root, { recursive: true, force: true }),
	};
}
