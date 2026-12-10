/**
 * The full loop end to end through `openEspec` on a real git repository (R-10.7).
 *
 * What: `tests/e2e.test.ts` admits a plan on the composition root, lets RED write the failing spec, approves it, lets
 * GREEN implement it, waits for PROVE's evidence, and promotes — all through the nine verbs, over real worktrees and a
 * real merge. The final read proves the chain is internally consistent: `PlanDoc` content is what the `GateDecision`
 * digests name and what `JobDoc.approvedPlan` froze, `ProofDoc` carries the passed verdict and its check, the promotion
 * receipt names the commit `main` actually points at, both worktrees' diffs are on the feature branch and merged to the
 * target, and the read-only reconciliation pass observes the landing as consistent (which records nothing by design).
 * Why: every other suite drives one slice; this one is the product — one machine, all verbs, one repository — and its
 * acceptance is that no document or receipt disagrees with any other or with git. A consistent promotion writes no
 * `ReconciliationEvent` (that family records divergences only), so the chain's last link is the pass's own empty result.
 * Depends on: `src/composition` (`openEspec`, the host git backend, the digest, reconciliation), the state barrel, and
 * the clock/faux/git/graph/tool helpers. Consumers: `pnpm test` (Phase 10).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHostBackend, openEspec, reconcile } from "../src/composition/index.ts";
import { planDigest } from "../src/composition/plan-digest.ts";
import {
	ProofDoc,
	ReconciliationEvent,
	jobBranch,
	planSignalKey,
	type ProofDocValue,
} from "../src/state/index.ts";
import { createClock } from "./helpers/clock.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { createGitFixture, type GitFixture } from "./helpers/git.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { MACHINE_PLAN_ID, gateDecisions, jobDocOf, planDocOf, rootEntries } from "./helpers/machine.ts";
import { PLAN } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = MACHINE_PLAN_ID;
const START = Date.UTC(2026, 11, 9, 9);

/** Script steps that write files, then answer: one tool round per file, then the phase's answer. */
function writes(files: ReadonlyArray<readonly [string, string]>, answer: string) {
	return [...files.map(([path, content]) => toolStep("write", { path, content })), fauxAssistantMessage(answer)];
}

/** The repository's initial branch is `main`, the plan's landing target. */
function mainFixture(): GitFixture {
	const fixture = createGitFixture({ files: { "shared.txt": "base\n" } });
	fixture.git(fixture.repository, ["branch", "-M", "main"]);
	return fixture;
}

test("R-10.7: the full loop through openEspec promotes to main and every document in the chain agrees", async () => {
	const fixture = mainFixture();
	const dir = mkdtempSync(join(tmpdir(), "espec-e2e-"));
	const clock = createClock(START);
	const backend = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	const machine = await openEspec({
		dir,
		models: fauxModel([
			...writes(
				[
					["spec.marker", "red wrote this\n"],
					["shared.txt", "spec\n"],
				],
				"RED wrote the failing spec.",
			),
			...writes(
				[
					["src.marker", "green wrote this\n"],
					["shared.txt", "green\n"],
				],
				"GREEN implemented the plan.",
			),
		]).models,
		context: BACKGROUND_CONTEXT,
		agent: { model: FAUX_MODEL },
		backend,
		now: clock.now,
	});
	try {
		// The whole loop through the verbs a host has: admission, start, approval, promotion.
		const { jobTaskId } = await machine.commitPlan(PLAN_ID, PLAN);
		assert.equal(await machine.start(PLAN_ID), "delivered");
		await parkedIn(machine.harness, jobTaskId, "spec-gate");
		assert.equal(await machine.approve(PLAN_ID, { approved: true, note: "the evidence is real" }), "delivered");
		await parkedIn(machine.harness, jobTaskId, "promote-gate");
		assert.equal(await machine.promote(PLAN_ID), "delivered");
		const terminal = await settled(machine.harness, jobTaskId);
		assert.equal(terminal.state.outcome.status, "completed");

		// PlanDoc: one committed plan, and every decision and the freeze hash those bytes.
		const plan = await planDocOf(machine.harness);
		assert.ok(plan !== undefined, "the plan document committed");
		assert.equal(plan.jobTaskId, jobTaskId);
		assert.equal(plan.plan.summary, PLAN.summary);
		const digest = planDigest(plan.plan);
		const decisions = await gateDecisions(machine.harness);
		assert.deepEqual(
			decisions.map((decision) => decision.verb),
			["commitPlan", "start", "approve", "promote"],
			"each verb journaled exactly one decision",
		);
		for (const decision of decisions) {
			assert.equal(decision.planDigest, digest, `${decision.verb} names the committed plan's bytes`);
			assert.equal(decision.planId, PLAN_ID);
		}
		assert.equal(decisions[1]?.key, planSignalKey(PLAN_ID), "the start answered the plan key");
		assert.equal(decisions[2]?.key, planSignalKey(PLAN_ID), "the approval answered entry 1");
		assert.equal(decisions[2]?.payload && (decisions[2].payload as { planDigest?: string }).planDigest, digest);

		// JobDoc: the receipts agree with the plan, the proof, and the landing.
		const job = await jobDocOf(machine.harness);
		assert.ok(job !== undefined);
		assert.equal(job.outcome, "proved");
		assert.equal(job.phase, "promote");
		assert.equal(job.gates.start?.entry, 1);
		assert.equal(job.gates.start?.key, planSignalKey(PLAN_ID));
		assert.equal(job.gates.promote?.entry, 1);
		assert.equal(job.gates.promote?.key, planSignalKey(PLAN_ID));
		assert.equal(job.gates.spec?.entry, 1);
		assert.equal(job.gates.spec?.approved, true);
		const frozen = job.approvedPlan;
		assert.ok(frozen !== undefined, "the spec gate froze the approved plan");
		assert.deepEqual(frozen.plan, plan.plan, "the frozen plan is the committed plan the human approved");
		assert.equal(frozen.planDigest, digest, "the frozen digest names those bytes");
		assert.equal(frozen.frozenAt, START, "the freeze read the one injected clock");
		assert.equal(job.gates.spec?.approvedPlan?.planDigest, digest, "the gate receipt names the same freeze");

		// ProofDoc: PROVE's evidence is a committed document, and the job's receipt is a reference to it, never a recompute.
		const proof: Readonly<ProofDocValue> | undefined = await machine.harness.snapshot(
			ProofDoc,
			PLAN_ID,
			BACKGROUND_CONTEXT,
		);
		assert.ok(proof !== undefined, "PROVE wrote the proof document");
		assert.deepEqual(proof.verdict, { verdict: "passed", attempt: 1, at: START });
		assert.equal(proof.checks.length, 1, "the plan's one evidence check ran once");
		const check = proof.checks[0];
		assert.ok(check !== undefined);
		assert.equal(check.check, "typecheck");
		assert.equal(check.attempt, 1);
		assert.equal(check.status, "passed");
		assert.equal(check.command, 'node -e "process.exit(0)"', "the plan's frozen command, not a model argument");
		assert.equal(check.exitCode, 0);
		assert.deepEqual(job.proof, {
			verdict: "passed",
			attempt: 1,
			checks: 1,
			doc: ProofDoc.definition.kind,
			at: START,
		});

		// The promotion receipt names the commit git actually produced, over the branch the job declared.
		const mainHead = fixture.git(fixture.repository, ["rev-parse", "main"]);
		const promotion = job.promotion;
		assert.ok(promotion !== undefined, "a completed landing mints the receipt");
		assert.deepEqual(promotion, {
			branch: jobBranch(PLAN_ID),
			target: "main",
			tip: mainHead,
			preEffectTip: fixture.base,
			at: START,
		});
		assert.equal(Number(fixture.git(fixture.repository, ["rev-list", "--merges", "--count", "main"])), 1);

		// Both worktrees landed onto the feature branch, and the merge put both on the target; `/src` overlaid last wins.
		assert.equal(fixture.git(fixture.repository, ["show", `${jobBranch(PLAN_ID)}:spec.marker`]), "red wrote this");
		assert.equal(fixture.git(fixture.repository, ["show", `${jobBranch(PLAN_ID)}:src.marker`]), "green wrote this");
		assert.equal(fixture.git(fixture.repository, ["show", "main:spec.marker"]), "red wrote this");
		assert.equal(fixture.git(fixture.repository, ["show", "main:src.marker"]), "green wrote this");
		assert.equal(fixture.git(fixture.repository, ["show", "main:shared.txt"]), "green", "the /src overlay landed last");

		// Every phase's conversation was registered, so a projection can find the runs without ancestry.
		for (const phase of ["red", "green", "prove"] as const) {
			const runs = job.runs.filter((run) => run.phase === phase);
			assert.equal(runs.length, 1, `one ${phase} run`);
			assert.ok(runs[0]?.conversationId !== undefined, `${phase} registered its conversation`);
		}

		// Reconciliation: the clean landing is consistent, so the read-only pass appends nothing at all.
		const appended = await reconcile(machine.harness, backend, { context: BACKGROUND_CONTEXT, now: clock.now });
		assert.deepEqual(appended, [], "a consistent promotion is not a divergence");
		assert.equal(job.divergence, undefined, "a proved job carries no divergence record");
		const events = (await rootEntries(machine.harness)).filter((entry) => ReconciliationEvent.is(entry));
		assert.deepEqual(events, [], "the chain's last link is the pass observing agreement, not an event");
	} finally {
		await machine.close().catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		fixture.cleanup();
	}
});
