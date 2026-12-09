/**
 * GreenTask — the GREEN phase, as a v1 stub that settles immediately.
 *
 * What: `espec.green` version 1 — one `run` phase committing a typed, completed outcome with no conversation, no
 * coding tools and no progress check, plus the identity `migrate` stub and the `aborted` abort handler.
 * Why: the supervisor must be provable on durable mechanics before a model or a workspace exists, so GREEN is spawned,
 * waited on and joined exactly as the real phase will be, and its body says only what the join reads. Phase 4 replaces
 * the body (frozen approved plan, audited coding pack, `run_tests` progress calls) with no version bump.
 * Depends on: pi-durable's task DSL and `phase-runs.ts` (the supervisor's input and stub-checkpoint types).
 * Consumers: `job.ts` (spawns it) and the loop test that routes the happy path into it.
 */
import { defineTask } from "@earendil-works/pi-durable";
import type { PhaseAttemptInput, PhaseStubState } from "./phase-runs.ts";

/** What a completed GREEN run hands the supervisor in Phase 2; the real evidence lands in Phase 4. */
export type GreenStubResult = { phase: "green"; attempt: number };

export const GreenTask = defineTask<PhaseAttemptInput, PhaseStubState, GreenStubResult>({
	name: "espec.green",
	version: 1,
	initial: () => ({ phase: "run" }),
	// Identity migration (Z7): see `red.ts` — the seam exists before the first real version bump.
	migrate: (input, checkpoint) => ({
		input: input as PhaseAttemptInput,
		checkpoint: checkpoint as PhaseStubState,
	}),
	phases: {
		run: async (task, runtime, context) => {
			const result: GreenStubResult = { phase: "green", attempt: task.input.attempt };
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
		},
	},
	abort: async (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
