/**
 * The `JobBackend` port — the vocabulary of one job's workspace lifecycle, with no implementation.
 *
 * What: the types a host backend implements for one admitted plan: `prepareJob` (the feature branch, the RED and GREEN
 * worktrees and the union view), `envFor` (a scoped execution environment per workspace reference), `land` and
 * `verify` (the one external effect and its read-only probe), and `close`.
 * Why: the workflow must reach a workspace without knowing whether it is a host worktree, a microVM or a remote runner
 * (D23). Keeping the port here makes it state vocabulary every zone can name; git, sandbox APIs and process spawning
 * live only in `composition/backend-git.ts` (and, post-MVP, the sandbox backends), so `workflow/promote.ts` can call
 * `land`/`verify` without importing an executor and `composition/reconcile.ts` can probe read-only through the same
 * seam. `JobLandingRefused` is the port's one typed refusal, so the workflow can distinguish a fail-closed landing from
 * an infrastructure fault without importing the implementation.
 * Depends on: the plan workspace vocabulary, the sandbox reference vocabulary, and pi-durable's root types (the
 * environment type is derived from `HarnessOptions["env"]`, so this file needs no `/env` import). Consumers:
 * `composition/backend-git.ts` (the host implementation), `workflow/red.ts` (through its factory), the env callback,
 * `workflow/promote.ts` and the guard suite.
 */
import type { HarnessOptions } from "@earendil-works/pi-durable";
import type { PlanWorkspace } from "./plan.ts";
import type { SandboxRef } from "./sandbox.ts";

/** The environment one workspace reference resolves to, as `HarnessOptions.env` builds it. */
export type JobExecutionEnv = NonNullable<Awaited<ReturnType<NonNullable<HarnessOptions["env"]>>>>;

/** What provisioning a job needs: the plan it belongs to and the workspace declaration frozen at admission. */
export type JobPrepareInput = {
	planId: string;
	workspace?: PlanWorkspace;
};

/**
 * The three workspace references `prepareJob` returns, all detached at the job's base commit.
 *
 * `spec` is RED's whole world, `src` is GREEN's, and `union` is the view PROVE reads (a third checkout on the host
 * backend, with the two worktree diffs overlaid on every `prepareJob`). The refs are `SandboxRef` values, so a phase
 * writes one into its
 * conversation's `SandboxDoc` and the env callback resolves exactly what the backend provisioned.
 */
export type JobWorkspace = {
	planId: string;
	/** The feature branch the job's worktrees hang off, deterministic from the planId. */
	branch: string;
	/** The commit the branch and every worktree were attached to. */
	base: string;
	/** RED's workspace: strictly `/spec`. */
	spec: SandboxRef;
	/** GREEN's workspace: strictly `/src`. */
	src: SandboxRef;
	/** PROVE's union view of both worktrees. */
	union: SandboxRef;
};

/** What landing the job needs: the branch, the target, and the two worktrees whose diffs it applies. */
export type JobLandInput = {
	planId: string;
	branch: string;
	target: string;
	spec: SandboxRef;
	src: SandboxRef;
};

/** What a landing reported: the tips the receipt records (`PromoteReceipt` without the clock stamp). */
export type JobLandResult = {
	branch: string;
	target: string;
	tip: string;
	preEffectTip: string;
};

/**
 * The one typed landing failure: the declared target moved, so the landing fails closed (R-6.2).
 *
 * Why it lives in the vocabulary rather than in the host backend: `workflow/promote.ts` must tell a refused landing
 * (a `promote-unsatisfied` park) from an infrastructure fault (a `failed` park), and the workflow zone may not import
 * composition. The class is the port's contract, so every backend refuses in the same type; the host backend is the
 * only implementation today. No force-merge and no reset ever repairs this — the human does.
 */
export class JobLandingRefused extends Error {
  /** The plan whose landing was refused. */
  readonly planId: string;
  /** The landing branch the job declared. */
  readonly target: string;
  /** Why the landing was refused, for the supervisor's park receipt and the operator. */
  readonly refusal: string;

  constructor(planId: string, target: string, refusal: string) {
    super(`plan ${planId}: landing into ${target} refused: ${refusal}`);
    this.name = "JobLandingRefused";
    this.planId = planId;
    this.target = target;
    this.refusal = refusal;
  }
}

/** What a read-only verification probe needs: the branch, its target, and the receipt it is checking. */
export type JobVerifyInput = {
	planId: string;
	branch: string;
	target: string;
	/** The tip a completed promotion receipt named, when one exists. */
	receiptTip?: string;
};

/** How verification found the target: consistent, applied but unreceipted, diverged, or unknowable. */
export type JobVerifyKind = "consistent" | "landed-unreceipted" | "target-diverged" | "unknown";

/** What a verification probe observed; the `kind` mirrors the reconciliation vocabulary, never fixes anything. */
export type JobVerifyResult = {
	kind: JobVerifyKind;
	targetHead?: string;
	receiptTip?: string;
	sourceTip?: string;
};

/**
 * One job's workspace backend.
 *
 * `prepareJob` is idempotent by the job workspace key (the deterministic branch): a rerun reattaches by name and
 * content and fails closed on a mismatch. `land` is the one sanctioned external effect; `verify` reads only; `close`
 * tears down what the backend provisioned.
 */
export type JobBackend = {
	/** The workspace backend this port speaks for, matching `PlanWorkspace["backend"]`. */
	readonly name: string;
	prepareJob(input: JobPrepareInput): Promise<JobWorkspace>;
	/** The environment for one workspace reference, or `undefined` when the backend cannot resolve it (fail closed). */
	envFor(ref: SandboxRef): JobExecutionEnv | undefined;
	/** Apply both worktree diffs to the branch and merge it to the target (R-6.11). */
	land(input: JobLandInput): Promise<JobLandResult>;
	/** Read-only probes: worktree tip and `merge-base --is-ancestor` against the target. */
	verify(input: JobVerifyInput): Promise<JobVerifyResult>;
	/** Release the workspace a reference names. Idempotent. */
	close(ref: SandboxRef): Promise<void>;
};
