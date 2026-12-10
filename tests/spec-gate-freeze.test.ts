/**
 * The spec-gate freeze: the plan an approval freezes is the plan content read inside the freezing commit, and the
 * digest chain (decision entry → signal → receipt → frozen content) names those exact bytes.
 *
 * Why: Z3/R-7.6 close the "amendment between the approval and the freeze" window. `amendPlan` before the freeze must win
 * — the gate re-reads `PlanDoc` with `tx.doc` inside the commit that freezes — and an amendment after the freeze must
 * never change the frozen plan or the digest the decision recorded. The never-admitted case proves the controller's
 * refusal instead: `approve` and `amendPlan` on an unknown planId throw `UnknownPlanError` before any commit, so the
 * session journals nothing. The freeze's own sentinel guard — the `isUncommittedPlan(plan)` throw in
 * `src/workflow/job.ts` — is driven by `tests/spec-gate-sentinel.test.ts`, which starts the supervisor at the spec gate
 * against an absent `PlanDoc` and delivers the approval directly; this suite never reaches that throw by design.
 *
 * What the sequential case does and does not prove: amending while the spec gate sleeps, then approving, disproves
 * admission-time caching — the freeze reads the document at freeze time, not the plan seen at `commitPlan`/`approve`.
 * It does not exercise the true R-7.6 interleave (an amendment landing between the `approve` commit and the freezing
 * commit): that window lives inside JobTask's spec-gate handler, which has no backend or model seam, and the controller
 * resumes scheduling immediately after its commit, so a controller-only interleave is racy. Rather than a flaky test,
 * that window is owned by Phase 10's approve→freeze drill (R-10.9); review and the drill carry it.
 *
 * Depends on: `tests/helpers/machine.ts` (the real machine and its readers), `graph.ts` (the durable waits), `plan.ts`
 * (the seed under amendment), `src/composition` (the machine and the one digest), and the state barrel. Consumers:
 * `pnpm test` (Phase 7). `tests/spec-gate-sentinel.test.ts` covers the sentinel throw this suite cannot reach.
 */
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { TaskId } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { test } from "node:test";
import { UnknownPlanError } from "../src/composition/index.ts";
import { planDigest } from "../src/composition/plan-digest.ts";
import { planSignalKey, type PlanContent } from "../src/state/index.ts";
import { parkedIn } from "./helpers/graph.ts";
import {
	MACHINE_PLAN_ID,
	gateDecisions,
	jobDocOf,
	openMachine,
	planDocOf,
	rootEntries,
} from "./helpers/machine.ts";
import { PLAN } from "./helpers/plan.ts";

const PLAN_ID = MACHINE_PLAN_ID;

/** The amended plan: same executable values, a different summary and steps, so only the frozen content can tell them apart. */
const AMENDED: PlanContent = {
	...PLAN,
	summary: "AMENDED: rewrite the session store instead of adding a cache.",
	steps: [{ action: "Rewrite the session store to persist through the new cache.", files: ["src/session/store.ts"] }],
};

/** One open machine, as the durable waits and readers see it. */
type Session = Awaited<ReturnType<typeof openMachine>>;

/** Start the admitted job and wait for the spec gate, with one RED answer scripted. */
async function toSpecGate(session: Session, jobTaskId: TaskId): Promise<void> {
	await parkedIn(session.machine.harness, jobTaskId, "plan-gate");
	assert.equal(await session.machine.start(PLAN_ID), "delivered");
	await parkedIn(session.machine.harness, jobTaskId, "spec-gate");
}

test("an amendPlan before the freeze is what the gate freezes, and the digest chain names those bytes", async () => {
	const session = await openMachine({
		steps: [fauxAssistantMessage("RED wrote the failing suite."), fauxAssistantMessage("GREEN implemented it.")],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await toSpecGate(session, jobTaskId);

		// The amendment lands while the gate sleeps: the freeze commit must read it, not a stale out-of-commit value.
		await machine.amendPlan(PLAN_ID, AMENDED);
		const committed = await planDocOf(machine.harness);
		assert.equal(committed?.plan.summary, AMENDED.summary, "the plan document holds the amended content");

		assert.equal(await machine.approve(PLAN_ID, { approved: true, note: "amended spec" }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "promote-gate");

		const job = await jobDocOf(machine.harness);
		const frozen = job?.approvedPlan;
		assert.ok(frozen !== undefined, "the gate froze a plan");
		assert.equal(frozen.plan.summary, AMENDED.summary, "the frozen plan is the amended content read in that commit");
		assert.deepEqual(frozen.plan.steps, AMENDED.steps);
		// The digest is over the bytes the document holds: admission normalizes `prove[].mode`, so the committed content is
		// the reference the decision, the signal, and the freeze all hash.
		assert.equal(frozen.planDigest, planDigest(committed?.plan as PlanContent), "the frozen digest names the frozen content");
		assert.equal(job?.gates.spec?.entry, 1);
		assert.equal(job?.gates.spec?.key, planSignalKey(PLAN_ID));

		const approval = (await gateDecisions(machine.harness)).find((decision) => decision.verb === "approve");
		assert.ok(approval !== undefined, "the approval is journaled");
		assert.equal(approval.planDigest, frozen.planDigest, "the decision and the freeze name one digest");
		assert.equal(approval.planDigest, planDigest(committed?.plan as PlanContent));
	} finally {
		await session.dispose();
	}
});

test("an amendPlan after the freeze cannot change the frozen plan or the recorded decision digest", async () => {
	const session = await openMachine({
		steps: [fauxAssistantMessage("RED wrote the failing suite."), fauxAssistantMessage("GREEN implemented it.")],
	});
	try {
		const { machine } = session;
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		await toSpecGate(session, jobTaskId);
		assert.equal(await machine.approve(PLAN_ID, { approved: true }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "promote-gate");

		const decisionBefore = (await gateDecisions(machine.harness)).find((decision) => decision.verb === "approve");
		const frozenBefore = (await jobDocOf(machine.harness))?.approvedPlan;
		assert.ok(decisionBefore !== undefined && frozenBefore !== undefined);

		// A late amendment changes the plan document only: the job executes the frozen plan, and the decision keeps naming
		// the bytes it saw, so a dashboard can show decision-digest against current-plan-digest for free.
		await machine.amendPlan(PLAN_ID, { ...AMENDED, summary: "LATE: a different plan entirely." });
		const current = await planDocOf(machine.harness);
		assert.equal(current?.plan.summary, "LATE: a different plan entirely.");
		assert.notEqual(planDigest(current?.plan as PlanContent), decisionBefore.planDigest, "the current plan moved on");

		const frozenAfter = (await jobDocOf(machine.harness))?.approvedPlan;
		assert.deepEqual(frozenAfter, frozenBefore, "the freeze is immutable");
		const decisionAfter = (await gateDecisions(machine.harness)).find((decision) => decision.verb === "approve");
		assert.equal(decisionAfter?.planDigest, decisionBefore.planDigest);
	} finally {
		await session.dispose();
	}
});

test("the gate refuses a plan that was never admitted, with zero writes", async () => {
	const session = await openMachine();
	try {
		const { machine } = session;
		// Both verbs refuse in the controller, before any signal or commit: the spec gate never wakes, so this pins the
		// refusal and its zero-write property. The freeze's own sentinel guard needs a gate that does wake on an absent
		// plan, which `tests/spec-gate-sentinel.test.ts` drives directly (see the header).
		const before = (await rootEntries(machine.harness)).length;
		await assert.rejects(machine.approve("never-admitted", { approved: true }), (error: unknown) => {
			assert.ok(error instanceof UnknownPlanError);
			return true;
		});
		await assert.rejects(machine.amendPlan("never-admitted", AMENDED), (error: unknown) => {
			assert.ok(error instanceof UnknownPlanError);
			return true;
		});
		assert.equal((await rootEntries(machine.harness)).length, before, "nothing was journaled");
		assert.equal(await planDocOf(machine.harness, "never-admitted"), undefined, "no plan document was created");
	} finally {
		await session.dispose();
	}
});
