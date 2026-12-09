/**
 * PromoteTask — the landing phase, as a v1 stub that settles immediately without running an effect.
 *
 * What: `espec.promote` version 1 — one `run` phase committing a completed, typed result, plus the identity `migrate`
 * stub and the `aborted` abort handler. No job backend, no git, no promotion receipt: the stub reports that the
 * supervisor's last join works, nothing about a landing.
 * Why: the supervisor's terminal path must be reachable before the one non-check external effect exists, so PROMOTE is
 * the real task kind, spawned conversation-owned and joined like every other child. Phase 6 replaces the body with the
 * effect sandwich (memoized key → backend `land` → receipt, `verify` on resume) and mints `JobDoc.promotion`; the
 * supervisor deliberately records no receipt here, because a stub cannot honestly say a merge happened.
 * Depends on: pi-durable's task DSL and `phase-runs.ts` (the stub-checkpoint type and the spawn/join helpers).
 * Consumers: `job.ts` (spawns it) and the loop test's happy path to the terminal outcome.
 */
import { defineTask } from "@earendil-works/pi-durable";
import type { PhaseStubState } from "./phase-runs.ts";

/** What PROMOTE is given: the plan whose job branch will be landed. */
export type PromoteInput = { planId: string };

/** What a completed PROMOTE run hands the supervisor in Phase 2; the promotion receipt lands in Phase 6. */
export type PromoteStubResult = { phase: "promote" };

export const PromoteTask = defineTask<PromoteInput, PhaseStubState, PromoteStubResult>({
	name: "espec.promote",
	version: 1,
	initial: () => ({ phase: "run" }),
	// Identity migration (Z7): see `red.ts` — the seam exists before the first real version bump.
	migrate: (input, checkpoint) => ({
		input: input as PromoteInput,
		checkpoint: checkpoint as PhaseStubState,
	}),
	phases: {
		run: async (_task, runtime, context) => {
			const result: PromoteStubResult = { phase: "promote" };
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
		},
	},
	abort: async (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
