/**
 * A test-only `JobBackend` that provisions no git: one temporary directory per plan and a plain Node environment.
 *
 * Why: the durable-mechanics suites drive RED's conversation, prompt, capture child and retry without caring which
 * workspace tier produced them; a fake backend keeps those tests about the engine instead of about worktrees, while the
 * RED slice's host-backend test uses `composition/backend-git.ts` for the real thing. The landing and its probe are an
 * in-memory no-op pair: they let the loop reach its terminal `proved` outcome without touching git, and the PROMOTE
 * suite uses the host backend whenever a real merge is the thing under test.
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
	// The in-memory landing: the base commit before the effect and a synthetic tip after it, so a rerun's probe can say
	// "landed" without git. Nothing here is a real merge; the PROMOTE suite is the one that proves the git path.
	const landings = new Map<string, { preEffectTip: string; tip: string }>();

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
		land: (input: JobLandInput): Promise<JobLandResult> => {
			const workspace = jobs.get(input.planId);
			const preEffectTip = workspace?.base ?? "0".repeat(40);
			const tip = "1".repeat(40);
			landings.set(input.planId, { preEffectTip, tip });
			return Promise.resolve({ branch: input.branch, target: input.target, tip, preEffectTip });
		},
		verify: (input: JobVerifyInput): Promise<JobVerifyResult> => {
			const base = jobs.get(input.planId)?.base ?? "0".repeat(40);
			const landing = landings.get(input.planId);
			const targetHead = landing?.tip ?? base;
			const sourceTip = landing?.tip ?? base;
			if (input.receiptTip !== undefined) {
				return Promise.resolve({
					kind: input.receiptTip === targetHead ? "consistent" : "target-diverged",
					targetHead,
					receiptTip: input.receiptTip,
					sourceTip,
				});
			}
			return Promise.resolve({ kind: "landed-unreceipted", targetHead, sourceTip });
		},
		close: (_ref: SandboxRef): Promise<void> => Promise.resolve(),
		rootFor: (planId: string) => join(root, planId),
		dispose: () => rmSync(root, { recursive: true, force: true }),
	};
}
