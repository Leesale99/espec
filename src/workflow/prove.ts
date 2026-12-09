/**
 * ProveTask — the PROVE phase, as a v1 stub that settles immediately with a passed verdict.
 *
 * What: `espec.prove` version 1 — one `run` phase committing a completed, typed result carrying the verdict and the
 * number of journaled checks the supervisor's proof receipt records (`0` here: nothing ran), plus the identity
 * `migrate` stub and the `aborted` abort handler.
 * Why: PROVE is the one phase with no agent, so the supervisor's route from "the proof is evidence" to "the promote
 * gate opens" has to be exercised before any evidence check exists; the stub is the smallest result the join can read,
 * and the failed-verdict route is encoded in the join even though this body never produces it. Phase 5 replaces the
 * body (own conversation, conversation-owned check tasks, `ProofDoc`) with no version bump.
 * Depends on: pi-durable's task DSL, `phase-runs.ts` (the supervisor's input and stub-checkpoint types), and the
 * proof verdict vocabulary. Consumers: `job.ts` (spawns it) and the loop test's happy path.
 */
import { defineTask } from "@earendil-works/pi-durable";
import type { ProofVerdict } from "../state/index.ts";
import type { PhaseAttemptInput, PhaseStubState } from "./phase-runs.ts";

/** What a completed PROVE run hands the supervisor in Phase 2; the journaled evidence lands in Phase 5. */
export type ProveStubResult = {
	phase: "prove";
	attempt: number;
	verdict: ProofVerdict;
	/** How many journaled check outcomes the proof holds; zero until Phase 5's checks exist. */
	checks: number;
};

export const ProveTask = defineTask<PhaseAttemptInput, PhaseStubState, ProveStubResult>({
	name: "espec.prove",
	version: 1,
	initial: () => ({ phase: "run" }),
	// Identity migration (Z7): see `red.ts` — the seam exists before the first real version bump.
	migrate: (input, checkpoint) => ({
		input: input as PhaseAttemptInput,
		checkpoint: checkpoint as PhaseStubState,
	}),
	phases: {
		run: async (task, runtime, context) => {
			const result: ProveStubResult = { phase: "prove", attempt: task.input.attempt, verdict: "passed", checks: 0 };
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), context);
		},
	},
	abort: async (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
