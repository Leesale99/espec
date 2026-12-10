/**
 * The spec-gate freeze fails closed on a plan that was never committed: the handler's sentinel throw faults the job
 * and the rolled-back commit leaves the frozen plan, the gate receipt, and the phase exactly as the sleep left them.
 *
 * Why: `src/workflow/job.ts` reads `PlanDoc` inside the freezing commit with `ABSENT_PLAN_SEED` — the one sanctioned
 * cross-family read — and a planId that reaches the spec gate with no committed plan must never freeze. The controller
 * cannot drive that state (`approve` refuses an unknown plan with `UnknownPlanError` before any signal), so
 * `tests/spec-gate-freeze.test.ts` pins only the verb's refusal; this suite starts the supervisor at the gate and
 * delivers the approval signal directly, which is the one way to reach the sentinel itself.
 *
 * What it proves: the production `spec-gate` handler runs against an absent `PlanDoc` (a real `tx.doc` read inside a
 * real commit, not a stub), the commit throws, the task settles `faulted`, and `JobDoc` after the fault is byte-for-byte
 * the committed sleep state — no `approvedPlan`, no `gates.spec` receipt, no `phase: "green"` — while no `PlanDoc`
 * appears. It does not prove the digest chain for a committed plan (that is `spec-gate-freeze.test.ts`), and it does not
 * exercise RED or any controller verb: this suite is the sentinel path alone.
 *
 * Depends on: `src/workflow` (`createWorkflowTasks`, whose production definition the wrapper delegates to),
 * `tests/helpers/harness.ts` (the memory Harness), `graph.ts` (the durable sleep and settlement waits), `clock.ts`,
 * `backend.ts`, and the state barrel (`JobDoc`, `PlanDoc`, `SpecApproval`, `planSignalKey`). Consumers: `pnpm test`.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTask } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { test } from "node:test";
import { JobDoc, PlanDoc, SpecApproval, planSignalKey } from "../src/state/index.ts";
import { createWorkflowTasks } from "../src/workflow/index.ts";
import { testBackend } from "./helpers/backend.ts";
import { createClock } from "./helpers/clock.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";

/** The planId the supervisor is given while no `PlanDoc` for it exists: the state the sentinel names. */
const GHOST_PLAN_ID = "never-committed-2026";
const START = Date.UTC(2026, 11, 9, 9);

test("the spec gate faults closed on a plan that was never committed, freezing nothing and advancing nothing", async () => {
	const backend = testBackend();
	const clock = createClock(START);

	// The test-only seam: the production definition with only the initial checkpoint replaced, so the supervisor starts
	// at the spec gate instead of replaying plan-gate and RED. Every handler — including the freeze being tested — is the
	// production one; the durable `tx.doc(PlanDoc, ...)` read inside the commit is untouched.
	const production = createWorkflowTasks(backend).JobTask.definition;
	const GhostJob = defineTask({
		...production,
		initial: () => ({ phase: "spec-gate" }),
	});

	const registry = createRegistry();
	registry.install(defineExtension({ name: "spec-gate-sentinel", tasks: [GhostJob] }));
	const { harness, close } = await openMemory({ registry, now: clock.now });
	try {
		const root = await harness.root(BACKGROUND_CONTEXT);
		const jobTaskId = await root.commit(
			(tx) =>
				tx.createTask(
					GhostJob,
					{ planId: GHOST_PLAN_ID },
					{ ownership: { kind: "conversation" }, background: true },
				),
			BACKGROUND_CONTEXT,
		);

		// The gate's first entry commits the job document's spec-gate checkpoint and sleeps on the plan key: that committed
		// state is the baseline a partial freeze would have to change.
		await parkedIn(harness, jobTaskId, "spec-gate", planSignalKey(GHOST_PLAN_ID));
		const before = await harness.snapshot(JobDoc, GHOST_PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(before !== undefined, "the gate sleep committed the job document");
		assert.equal(before.phase, "spec-gate");
		assert.equal(before.approvedPlan, null, "nothing was frozen before the approval");
		assert.equal(before.gates.spec, undefined, "the gate has no receipt before the approval");

		// The approval the controller would have delivered had the plan been admitted: same signal, same key. The gate
		// wakes, reads it, and enters the freezing commit, whose `PlanDoc` read sees the absent seed.
		const delivered = await harness.signal(
			jobTaskId,
			SpecApproval,
			planSignalKey(GHOST_PLAN_ID),
			{ approved: true, planDigest: "0".repeat(64) },
			BACKGROUND_CONTEXT,
		);
		assert.equal(delivered, "delivered");

		const record = await settled(harness, jobTaskId);
		assert.equal(record.state.status, "terminal");
		assert.equal(record.state.outcome.status, "faulted", "a throwing commit callback faults the phase");
		assert.match(record.state.outcome.error.message, /the spec gate approved a plan that was never committed/);

		// Fail closed, rule 8: a throwing commit callback leaves nothing of its own writes. The job document is exactly the
		// sleep state the gate committed before the approval, and no plan document was created as a side effect.
		const after = await harness.snapshot(JobDoc, GHOST_PLAN_ID, BACKGROUND_CONTEXT);
		assert.deepEqual(after, before, "the rolled-back freeze changed no field of the job document");
		assert.equal(after?.phase, "spec-gate", "the job never advanced to green");
		assert.equal(after?.approvedPlan, null, "no plan was frozen");
		assert.equal(after?.gates.spec, undefined, "no spec-gate receipt was written");
		assert.equal(
			await harness.snapshot(PlanDoc, GHOST_PLAN_ID, BACKGROUND_CONTEXT),
			undefined,
			"the freeze did not conjure a plan document",
		);
	} finally {
		await close();
		backend.dispose();
	}
});
