/**
 * PromoteTask — PROMOTE: the one external effect, memoized before it runs and verified by reads on every rerun.
 *
 * What: `espec.promote` version 1 with one `run` phase and the effect sandwich as its whole body: a receipt memo
 * (`promote.receipt`) present means the landing already completed, so the task settles from the memo with no effect; an
 * effect memo (`promote.effect`) written first-write-wins before the landing means a rerun must verify through the job
 * backend's read-only probes and re-apply the landing only when it did not land; the receipt memo is written only after
 * `backend.land` returned, and one terminal commit carries it to the supervisor. The `abort` handler runs the same
 * read-only verification and commits one terminal `aborted` outcome carrying `effectStatus` and the verdict the
 * supervisor copies into `JobDoc.divergence`.
 * Why: a landing is the only thing espec does outside its own store, so the process's crash window around it is the
 * whole design (D23, R-6.1/R-6.8). A memoized intent is durable before the effect starts; a rerun never merges twice; a
 * receipt is minted only by a completed run (R-6.3); and an abort cannot leave an unjournaled effect behind because the
 * handler records what it observed. The git itself lives in `composition/backend-git.ts`; this file keeps only the
 * sandwich and the fail-closed decisions.
 * Depends on: the state barrel (`JobBackend`, `JobLandingRefused`, `PromoteReceipt`, `SandboxRef`,
 * `ReconciliationKind`) and pi-durable's task DSL. Consumers: `workflow/index.ts`'s `createWorkflowTasks(backend)`,
 * which binds the host backend through `createPromoteTask`, and the supervisor, which spawns it conversation-owned in
 * GREEN's conversation and joins its outcome.
 *
 * The `preEffectTip` crash-window choice: the effect memo must carry the target's pre-effect tip, but `land` returns it
 * only after the effect. So a fresh run captures it with a read-only `backend.verify` probe *before* writing the effect
 * memo, and the memo stores that observed head. A rerun after the effect landed therefore reconstructs the receipt with
 * the same `preEffectTip` the first run saw, never with a guess; if the probe cannot read the target, the run fails
 * closed (`promote-unsatisfied`) rather than writing an effect memo it could not later verify.
 */
import { defineTask, type PhaseHandler, type Task } from "@earendil-works/pi-durable";
import {
	JobLandingRefused,
	type JobBackend,
	type PromoteReceipt,
	type ReconciliationKind,
	type SandboxRef,
} from "../state/index.ts";

/** The memo holding the intended effect; first-write-wins, so a rerun keeps the window the first run opened. */
const EFFECT = "promote.effect";

/** The memo holding the completed promotion receipt; present means the landing already happened and must not repeat. */
const RECEIPT = "promote.receipt";

/** What PROMOTE is given: the plan whose job branch lands, and the target frozen from the job input at admission. */
export type PromoteInput = {
	planId: string;
	/** The landing branch; absent means the job's workspace declared none, which fails closed with no effect. */
	target?: string;
};

/** PROMOTE's only checkpoint: one run that either settles from a memo, lands, or refuses. */
export type PromoteState = { phase: "run" };

/** How an aborted promotion left the target, the value the supervisor copies into the divergence record. */
export type PromoteEffectStatus = "landed" | "not-landed" | "unknown";

/** A completed landing: the receipt the supervisor mints as `JobDoc.promotion`, minus its `at` stamp. */
export type PromoteLanded = {
	phase: "promote";
	status: "landed";
	branch: string;
	target: string;
	/** The target's head after the merge commit. */
	tip: string;
	/** The target's head before the effect, captured by a read-only probe before the effect memo. */
	preEffectTip: string;
};

/** A landing the backend refused (a diverged target): completed, because the task did its job by not landing. */
export type PromoteUnsatisfied = {
	phase: "promote";
	status: "unsatisfied";
	/** Why the landing was refused, for the `promote-unsatisfied` park receipt's operator. */
	reason: string;
};

/** What an aborted PROMOTE hands the supervisor: the effect status and the verdict behind it (R-6.8/R-6.9). */
export type PromoteAbortResult = {
	phase: "promote";
	/** Discriminant so the aborted result shares the task's one result type with the completed ones. */
	status: "aborted";
	effectStatus: PromoteEffectStatus;
	/** Present whenever an effect memo made verification possible; absent when nothing was ever landed. */
	verification?: PromoteVerification;
};

/** What a completed PROMOTE run hands the supervisor; only `landed` mints a promotion receipt (R-6.3). */
export type PromoteResult = PromoteLanded | PromoteUnsatisfied;

/** Every outcome a PROMOTE task can carry: the completed results plus the abort handler's own. */
export type PromoteTaskResult = PromoteResult | PromoteAbortResult;

/** The read-only verdict the abort handler observed, in the `ReconciliationEvent` shape the supervisor records. */
export type PromoteVerification = {
	kind: ReconciliationKind;
	targetHead?: string;
	receiptTip?: string;
	sourceTip?: string;
};

/** The task token the supervisor spawns; its checkpoint union is PROMOTE's own, not a phase stub. */
export type PromoteTaskToken = Task<PromoteInput, PromoteState, PromoteTaskResult, object>;

/**
 * The effect intent: the branch, both phase worktree references, the target and the base the landing composes over.
 * Stored as plain JSON in the memo, so a rerun re-lands without calling `prepareJob` again (the branch has moved by
 * then, and `prepareJob`'s reattach check would refuse it).
 */
type PromoteEffect = {
	branch: string;
	red: SandboxRef;
	green: SandboxRef;
	target: string;
	base: string;
	preEffectTip: string;
};

/** The two types a promote phase handler receives, derived from `PhaseHandler` so the zone needs no chord import. */
type PromoteHandler = PhaseHandler<PromoteInput, PromoteState, PromoteState, PromoteTaskResult, object>;
type PromoteRuntime = Parameters<PromoteHandler>[1];
type PromoteContext = Parameters<PromoteHandler>[2];

/** Commit the one terminal outcome both the completed and the refused paths share. */
async function settle(runtime: PromoteRuntime, context: PromoteContext, result: PromoteResult): Promise<void> {
	await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
}

/** Fail closed without an effect: the supervisor parks the job with reason `promote-unsatisfied` (R-6.2). */
async function unsatisfied(runtime: PromoteRuntime, context: PromoteContext, reason: string): Promise<void> {
	await settle(runtime, context, { phase: "promote", status: "unsatisfied", reason });
}

/** A completed landing's supervisor-facing result, from the receipt the memo holds. */
function landed(receipt: PromoteReceipt): PromoteLanded {
	return {
		phase: "promote",
		status: "landed",
		branch: receipt.branch,
		target: receipt.target,
		tip: receipt.tip,
		preEffectTip: receipt.preEffectTip,
	};
}

/**
 * Land and publish the receipt: the effect happens between commits, the receipt memo lands first, then one terminal
 * commit. A refused landing is a completed `unsatisfied` result, never a fault; anything else propagates.
 */
async function land(
	backend: JobBackend,
	runtime: PromoteRuntime,
	context: PromoteContext,
	planId: string,
	effect: PromoteEffect,
): Promise<void> {
	let result;
	try {
		result = await backend.land({
			planId,
			branch: effect.branch,
			target: effect.target,
			spec: effect.red,
			src: effect.green,
		});
	} catch (error) {
		if (error instanceof JobLandingRefused) {
			await unsatisfied(runtime, context, error.refusal);
			return;
		}
		throw error;
	}
	const receipt: PromoteReceipt = {
		branch: result.branch,
		target: result.target,
		tip: result.tip,
		preEffectTip: result.preEffectTip,
		at: runtime.now(),
	};
	// First-write-wins returns the durable winner; a concurrent receipt can only be a replay of this same effect.
	const durable = await runtime.memo<PromoteReceipt>(RECEIPT, receipt, context);
	await settle(runtime, context, landed(durable));
}

/**
 * Build PROMOTE for one job backend (D23): the definition is a factory because `land` and `verify` are host-injected.
 *
 * The run phase is one ordered decision: receipt memo → settle; otherwise effect memo → verify and (only when the effect
 * did not land) land; otherwise provision, capture the pre-effect tip read-only, write the effect memo first-write-wins,
 * then land. The abort handler is the same verification with no effect and one terminal `aborted` commit.
 */
export function createPromoteTask(backend: JobBackend): PromoteTaskToken {
	const run: PromoteHandler = async (task, runtime, context) => {
		const { planId, target } = task.input;

		// (1) A receipt already exists: the effect completed before an earlier crash; settle from it, no effect.
		const receipt = await runtime.memo<PromoteReceipt>(RECEIPT, context);
		if (receipt !== undefined) {
			await settle(runtime, context, landed(receipt));
			return;
		}

		// (2) An effect was intended. Verify instead of trusting it, and re-apply only when it did not land (R-6.1).
		const existing = await runtime.memo<PromoteEffect>(EFFECT, context);
		if (existing !== undefined) {
			const found = await backend.verify({ planId, branch: existing.branch, target: existing.target });
			if (found.targetHead === undefined) {
				await unsatisfied(runtime, context, "the target's head could not be read, so the landing is unknown");
				return;
			}
			if (found.targetHead === existing.preEffectTip) {
				// The target is where the effect started: nothing landed, so the same intent may be applied again.
				await land(backend, runtime, context, planId, existing);
				return;
			}
			if (found.kind === "landed-unreceipted") {
				// The source tip is reachable from the target head: the merge landed and only the outcome was lost.
				const reconstructed: PromoteReceipt = {
					branch: existing.branch,
					target: existing.target,
					tip: found.targetHead,
					preEffectTip: existing.preEffectTip,
					at: runtime.now(),
				};
				const durable = await runtime.memo<PromoteReceipt>(RECEIPT, reconstructed, context);
				await settle(runtime, context, landed(durable));
				return;
			}
			await unsatisfied(runtime, context, `the target moved to ${found.targetHead} without a readable landing`);
			return;
		}

		// (3) A fresh landing: provision, capture the pre-effect tip read-only, then write the intent before the effect.
		if (target === undefined) {
			await unsatisfied(runtime, context, "the job's frozen workspace names no landing target");
			return;
		}
		const workspace = await backend.prepareJob({ planId });
		const before = await backend.verify({ planId, branch: workspace.branch, target });
		if (before.targetHead === undefined) {
			await unsatisfied(runtime, context, "the target's head could not be read before the effect");
			return;
		}
		const effect = await runtime.memo<PromoteEffect>(
			EFFECT,
			{
				branch: workspace.branch,
				red: workspace.spec,
				green: workspace.src,
				target,
				base: workspace.base,
				preEffectTip: before.targetHead,
			},
			context,
		);
		await land(backend, runtime, context, planId, effect);
	};

	const abort: PromoteHandler = async (task, runtime, context) => {
		const { planId } = task.input;
		const effect = await runtime.memo<PromoteEffect>(EFFECT, context);
		let outcome: PromoteAbortResult;
		if (effect === undefined) {
			// Nothing was ever intended, so nothing can have landed: no divergence, no probe.
			outcome = { phase: "promote", status: "aborted", effectStatus: "not-landed" };
		} else {
			let verification: PromoteVerification;
			try {
				const found = await backend.verify({ planId, branch: effect.branch, target: effect.target });
				verification =
					found.targetHead === undefined
						? { kind: "unknown" }
						: {
								kind: found.kind,
								targetHead: found.targetHead,
								...(found.receiptTip === undefined ? {} : { receiptTip: found.receiptTip }),
								...(found.sourceTip === undefined ? {} : { sourceTip: found.sourceTip }),
							};
			} catch {
				verification = { kind: "unknown" };
			}
			outcome = {
				phase: "promote",
				status: "aborted",
				effectStatus: effectStatusOf(effect, verification),
				verification,
			};
		}
		await runtime.commit(
			() => ({ status: "terminal", outcome: { status: "aborted", result: outcome } }),
			context,
		);
	};

	return defineTask<PromoteInput, PromoteState, PromoteTaskResult>({
		name: "espec.promote",
		version: 1,
		initial: () => ({ phase: "run" }),
		// Identity migration (Z7): no store predates the release, and the seam keeps the first real bump a normal change.
		migrate: (input, checkpoint) => ({
			input: input as PromoteInput,
			checkpoint: checkpoint as PromoteState,
		}),
		phases: { run },
		abort,
	});
}

/**
 * Classify what an abort's verification means for the effect (R-6.8): landed when the source tip is reachable from the
 * target head, not-landed while the target still sits at the recorded pre-effect tip, unknown for everything else —
 * probes that failed, or a target that moved without a readable landing. Never a guess.
 */
function effectStatusOf(effect: PromoteEffect, verification: PromoteVerification): PromoteEffectStatus {
	if (verification.targetHead === undefined) return "unknown";
	if (verification.targetHead === effect.preEffectTip) return "not-landed";
	if (verification.kind === "landed-unreceipted") return "landed";
	return "unknown";
}
