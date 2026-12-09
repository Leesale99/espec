/**
 * RedTask — the RED phase, as a v1 stub that settles immediately.
 *
 * What: `espec.red` version 1 — one `run` phase that commits a typed, completed outcome with no model, no conversation
 * and no capture check, the identity `migrate` stub every definition carries (Z7), and an abort handler that settles
 * the task `aborted`.
 * Why: the Phase-2 supervisor has to be verifiable on durable mechanics alone — spawn, wait, join, gate, park — before
 * a single token is spent, so RED exists as the real task kind with the real name and a body that only says
 * "completed". Phase 3 replaces this file's body (owned conversation, prompt, capture check, attempt loop) with no
 * version bump, because no store predates the release.
 * Depends on: pi-durable's task DSL and `phase-runs.ts` (the input and stub-checkpoint types the supervisor spawns
 * with). Consumers: `job.ts` (spawns it) and the test suites that drive the loop.
 */
import { defineTask } from "@earendil-works/pi-durable";
import type { PhaseAttemptInput, PhaseStubState } from "./phase-runs.ts";

/** What a completed RED run hands the supervisor in Phase 2; the real evidence lands in Phase 3. */
export type RedStubResult = { phase: "red"; attempt: number };

export const RedTask = defineTask<PhaseAttemptInput, PhaseStubState, RedStubResult>({
	name: "espec.red",
	version: 1,
	initial: () => ({ phase: "run" }),
	// Identity migration (Z7): a clean build has no older checkpoint, and the seam keeps the first real bump normal.
	migrate: (input, checkpoint) => ({
		input: input as PhaseAttemptInput,
		checkpoint: checkpoint as PhaseStubState,
	}),
	phases: {
		run: async (task, runtime, context) => {
			const result: RedStubResult = { phase: "red", attempt: task.input.attempt };
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
		},
	},
	abort: async (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
