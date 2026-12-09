/**
 * The Phase-5 PROVE slice: real commands and real git — the union workspace, the conversation-owned evidence checks,
 * the manual failFast short-circuit, failure-as-evidence, the capture fallback, the typed no-evidence failure, and the
 * retry that appends a second attempt.
 *
 * Why: PROVE is the only phase with no agent, so its authority has to be observed where it is durable: the committed
 * `ProofDoc` outcomes and verdict receipt, the terminal check-task records, the job's proof receipt and park, and the
 * union checkout the checks actually read. The host backend is the real git implementation over the shared fixture, so
 * a green run also proves the overlay (`base ∘ /spec ∘ /src`) is what PROVE verified. Each case drives the loop through
 * the same signals a controller will deliver — `StartRequest`, `SpecApproval`, `RetryRequest` — and observes the Harness
 * instead of sleeping on internals.
 *
 * Depends on: `tests/helpers/harness.ts`, `graph.ts`, `clock.ts`, `faux.ts`, `tool.ts`, `backend.ts`, `git.ts`,
 * `plan.ts`, `composition/backend-git.ts` (the real host backend), and the state/workflow barrels.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { ConversationId, Entry, Harness } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createHostBackend } from "../src/composition/index.ts";
import {
	JobDoc,
	ProofDoc,
	ProofEvent,
	RetryRequest,
	SandboxDoc,
	SpecApproval,
	StartRequest,
	planSignalKey,
	type PlanContent,
} from "../src/state/index.ts";
import { createWorkflowTasks, retryKey, type ProveResult } from "../src/workflow/index.ts";
import { testBackend } from "./helpers/backend.ts";
import { createClock } from "./helpers/clock.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { createGitFixture, type GitFixture } from "./helpers/git.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);
/** The signal payload's digest is trusted as given until Phase 7 mints the real sha-256 in composition. */
const DIGEST = "digest-test";

/** RED's expected evidence: a suite that fails. */
const CAPTURE_FAILS = 'node -e "process.exit(1)"';

/** A check that reads both worktrees' writes through the union view; it exits nonzero when either is missing. */
const UNION_CHECK =
	`node -e "const fs=require('fs');const red=fs.readFileSync('spec.marker','utf8');const green=fs.readFileSync('src.marker','utf8');if(!red.includes('red')||!green.includes('green'))process.exit(1)"`;

/** A plan with the given prove suite (or none) and a capture command RED's first attempt expects to fail. */
function planWith(prove: PlanContent["prove"], capture = CAPTURE_FAILS): PlanContent {
	return { ...PLAN, capture: { command: capture }, prove };
}

/** Open a session around the real host backend over `fixture`, admit `plan`, and start it. */
async function started(options: {
	plan: PlanContent;
	steps: Parameters<typeof fauxModel>[0];
	fixture: GitFixture;
}) {
	const backend = createHostBackend({
		repository: options.fixture.repository,
		worktrees: options.fixture.worktrees,
		base: options.fixture.base,
	});
	const clock = createClock(START);
	const { harness, close } = await openMemory({
		registry: workflowRegistry({ planId: PLAN_ID, backend }),
		now: clock.now,
		models: fauxModel(options.steps).models,
		env: sandboxEnv(backend),
	});
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: options.plan, now: clock.now });
	await parkedIn(harness, jobTaskId, "plan-gate");
	await harness.signal(
		jobTaskId,
		StartRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester", at: clock.now() },
		BACKGROUND_CONTEXT,
	);
	return { harness, close, root, jobTaskId, clock, fixture: options.fixture, backend };
}

/** Start the job, let RED run, and approve at the spec gate so GREEN is next. */
async function approve(session: Awaited<ReturnType<typeof started>>): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "spec-gate");
	await session.harness.signal(
		session.jobTaskId,
		SpecApproval,
		planSignalKey(PLAN_ID),
		{ approved: true, planDigest: DIGEST },
		BACKGROUND_CONTEXT,
	);
}

/** The committed job document, as a watcher reads it. */
function jobDoc(session: Awaited<ReturnType<typeof started>>) {
	return session.harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
}

/** Every task of one kind, read in a commit because the Harness exposes no scan. */
async function tasksOfKind(session: Awaited<ReturnType<typeof started>>, kind: string) {
	return session.root.commit((tx) => tx.scanTasks({ kind }, 50), BACKGROUND_CONTEXT);
}

/** The root conversation's committed entries, oldest first. */
async function rootEntries(harness: Harness, rootId: ConversationId): Promise<Entry[]> {
	const conversation = await harness.conversation(rootId, BACKGROUND_CONTEXT);
	assert.ok(conversation !== undefined, "the root conversation exists");
	const page = await conversation.entries({ order: "ascending" }, 500, undefined, BACKGROUND_CONTEXT);
	return page.items;
}

/** A step that writes a marker in the phase worktree, then answers. */
function writes(path: string, content: string, answer: string) {
	return [toolStep("write", { path, content }), fauxAssistantMessage(answer)];
}

test("PROVE runs its checks on its own conversation over the union view and advances to promote-gate", async () => {
	const fixture = createGitFixture({ files: { "src/base.txt": "committed base\n" } });
	const session = await started({
		fixture,
		plan: planWith([{ name: "union", command: UNION_CHECK }]),
		steps: [
			...writes("spec.marker", "red wrote this\n", "RED wrote the failing spec."),
			...writes("src.marker", "green wrote this\n", "GREEN implemented the plan."),
		],
	});
	try {
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");

		const job = await jobDoc(session);
		assert.ok(job !== undefined);
		assert.equal(job.phase, "promote-gate");
		assert.deepEqual(job.attempts, { red: 1, green: 1, prove: 1 }, "one attempt per phase");
		assert.equal(job.proof?.verdict, "passed");
		assert.equal(job.proof?.attempt, 1);
		assert.equal(job.proof?.checks, 1, "the proof receipt counts the journaled outcomes");
		assert.equal(job.proof?.doc, "espec.proof");

		const proof = await session.harness.snapshot(ProofDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.equal(proof?.verdict?.verdict, "passed");
		assert.equal(proof?.verdict?.attempt, 1);
		assert.equal(proof?.checks.length, 1);
		const outcome = proof?.checks[0];
		assert.equal(outcome?.check, "union");
		assert.equal(outcome?.attempt, 1);
		assert.equal(outcome?.status, "passed");
		assert.equal(outcome?.command, UNION_CHECK);
		assert.equal(outcome?.exitCode, 0);
		assert.equal(outcome?.at, START, "the outcome is stamped on the injected clock");

		// PROVE's own conversation names the union view; both worktrees' uncommitted writes are in that one checkout.
		const proveRun = job.runs.findLast((run) => run.phase === "prove");
		assert.ok(proveRun?.conversationId !== undefined, "the supervisor recorded PROVE's conversation");
		const sandbox = await session.harness.snapshot(SandboxDoc, proveRun.conversationId, BACKGROUND_CONTEXT);
		assert.equal(sandbox?.ref?.kind, "union");
		const unionPath = join(fixture.worktrees, PLAN_ID, "union");
		assert.equal(sandbox?.ref?.kind === "union" ? sandbox.ref.path : "", unionPath, "the SandboxDoc names the union view");
		assert.deepEqual(sandbox?.ref?.kind === "union" ? sandbox.ref.worktrees : [], [
			join(fixture.worktrees, PLAN_ID, "spec"),
			join(fixture.worktrees, PLAN_ID, "src"),
		]);
		assert.equal(existsSync(join(unionPath, "spec.marker")), true, "RED's write reached the union view");
		assert.equal(existsSync(join(unionPath, "src.marker")), true, "GREEN's write reached the union view");

		// The env the checks resolve is that same union view: both files are readable through it.
		const env = sandbox?.ref === null || sandbox?.ref === undefined ? undefined : session.backend.envFor(sandbox.ref);
		assert.ok(env !== undefined, "the union reference resolves an environment");
		const red = await env.readTextFile("spec.marker", BACKGROUND_CONTEXT);
		const green = await env.readTextFile("src.marker", BACKGROUND_CONTEXT);
		assert.equal(red.ok && red.value.includes("red"), true);
		assert.equal(green.ok && green.value.includes("green"), true);

		// The check is conversation-owned in PROVE's conversation, not a supervisor or phase-task child.
		const checks = await tasksOfKind(session, "espec.check.command");
		assert.equal(checks.items.length, 1);
		const record = checks.items[0];
		assert.equal(record?.conversationId, proveRun.conversationId);
		assert.equal(record?.owner, undefined, "a conversation-owned check has no task owner");

		// One ProofEvent per attempt, announced on the root.
		const events = (await rootEntries(session.harness, session.root.id)).filter((entry) => ProofEvent.is(entry));
		assert.equal(events.length, 1);
		assert.deepEqual(events[0]?.data, { planId: PLAN_ID, verdict: "passed", attempt: 1, at: START });
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a failing check is completed evidence: the job parks failed with the journaled outcome", async () => {
	const fixture = createGitFixture();
	const session = await started({
		fixture,
		plan: planWith([{ name: "boom", command: 'node -e "console.error(\'boom\');process.exit(7)"' }]),
		steps: [fauxAssistantMessage("RED wrote the failing spec."), fauxAssistantMessage("GREEN implemented the plan.")],
	});
	try {
		await approve(session);
		const park = await parkedIn(session.harness, session.jobTaskId, "needs-human");
		assert.deepEqual(park.state.signals?.map((signal) => signal.signal), [
			"espec.human-intervention",
			"espec.retry-request",
		]);
		const job = await jobDoc(session);
		assert.deepEqual(job?.park, { round: 0, from: "prove", reason: "failed" });
		assert.equal(job?.proof?.verdict, "failed", "the supervisor joins the proof receipt before parking");
		assert.equal(job?.proof?.checks, 1);

		const proof = await session.harness.snapshot(ProofDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.equal(proof?.verdict?.verdict, "failed");
		assert.equal(proof?.verdict?.attempt, 1);
		const outcome = proof?.checks[0];
		assert.equal(outcome?.status, "failed");
		assert.equal(outcome?.exitCode, 7);
		assert.equal(typeof outcome?.outputRef, "string", "the failed check names its streamed output");
		assert.equal(job?.proof?.doc, "espec.proof", "the park receipt references the journaled outcomes");

		// Failure-as-evidence: the check task is terminal and completed, with `passed: false` (example 32).
		const checks = await tasksOfKind(session, "espec.check.command");
		assert.equal(checks.items.length, 1);
		const state = checks.items[0]?.state;
		assert.equal(state?.status, "terminal");
		assert.equal(state?.status === "terminal" ? state.outcome.status : undefined, "completed");
		const result =
			state?.status === "terminal" && state.outcome.status === "completed"
				? (state.outcome.result as { passed?: boolean; exit?: number })
				: undefined;
		assert.equal(result?.passed, false);
		assert.equal(result?.exit, 7);

		const events = (await rootEntries(session.harness, session.root.id)).filter((entry) => ProofEvent.is(entry));
		assert.deepEqual(events.map((entry) => entry.data.verdict), ["failed"]);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a failFast failure never creates the rest of its group, and the allSettled group still records every outcome", async () => {
	const fixture = createGitFixture();
	const session = await started({
		fixture,
		plan: planWith([
			{ name: "first", command: 'node -e "process.exit(1)"', mode: "failFast" },
			{ name: "second", command: 'node -e "process.exit(0)"', mode: "failFast" },
			{ name: "third", command: 'node -e "process.exit(0)"', mode: "allSettled" },
			{ name: "fourth", command: 'node -e "process.exit(0)"', mode: "allSettled" },
		]),
		steps: [fauxAssistantMessage("RED wrote the failing spec."), fauxAssistantMessage("GREEN implemented the plan.")],
	});
	try {
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "needs-human");

		// The skipped check was never created: only three check tasks exist, and `second` is not one of them.
		const checks = await tasksOfKind(session, "espec.check.command");
		const created = checks.items.map((record) => (record.input as { check: string }).check).sort();
		assert.deepEqual(created, ["first", "fourth", "third"], "the failFast group short-circuited before `second`");

		const proof = await session.harness.snapshot(ProofDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.deepEqual(
			proof?.checks.map((outcome) => [outcome.check, outcome.status]),
			[
				["first", "failed"],
				["second", "skipped"],
				["third", "passed"],
				["fourth", "passed"],
			],
			"the skipped member is evidence, and the independent group accumulated",
		);
		const job = await jobDoc(session);
		assert.equal(job?.proof?.checks, 4, "the receipt counts executed and skipped outcomes");
		assert.equal(job?.park?.reason, "failed");
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("RetryRequest scope prove appends a second attempt and a passing verdict advances", async () => {
	const fixture = createGitFixture();
	// The command fails once, then passes: the marker lives outside the worktrees so the overlay cannot erase it.
	const marker = join(fixture.root, "proof.marker");
	const flaky = `node -e "const fs=require('fs');if(!fs.existsSync('${marker}')){fs.writeFileSync('${marker}','');process.exit(1)}process.exit(0)"`;
	const session = await started({
		fixture,
		plan: planWith([{ name: "flaky", command: flaky }]),
		steps: [fauxAssistantMessage("RED wrote the failing spec."), fauxAssistantMessage("GREEN implemented the plan.")],
	});
	try {
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "needs-human");
		const parked = await jobDoc(session);
		assert.equal(parked?.park?.reason, "failed");
		const round = parked?.park?.round ?? 0;
		assert.equal(parked?.attempts.prove, 1);

		// R-5.6: the park's retry re-enters PROVE as a new phase attempt; the supervisor spends the attempt and the
		// router resumes the prove checkpoint.
		const delivered = await session.harness.signal(
			session.jobTaskId,
			RetryRequest,
			retryKey(PLAN_ID, round),
			{ scope: "prove" },
			BACKGROUND_CONTEXT,
		);
		assert.equal(delivered, "delivered");
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");

		const job = await jobDoc(session);
		assert.equal(job?.attempts.prove, 2, "the retry spent a second prove attempt");
		assert.equal(job?.proof?.verdict, "passed");
		assert.equal(job?.proof?.attempt, 2);

		const proof = await session.harness.snapshot(ProofDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.deepEqual(
			proof?.checks.map((outcome) => [outcome.attempt, outcome.status]),
			[
				[1, "failed"],
				[2, "passed"],
			],
			"the retry appended evidence instead of erasing the failed run",
		);
		assert.deepEqual(proof?.verdict, { verdict: "passed", attempt: 2, at: START });

		// One ProofEvent per attempt.
		const events = (await rootEntries(session.harness, session.root.id)).filter((entry) => ProofEvent.is(entry));
		assert.deepEqual(
			events.map((entry) => [entry.data.attempt, entry.data.verdict]),
			[
				[1, "failed"],
				[2, "passed"],
			],
		);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a plan without a prove suite re-runs the capture command as its single check", async () => {
	const fixture = createGitFixture();
	// RED's capture must fail; PROVE's fallback re-run of the same command must pass, so the marker flips the exit.
	const marker = join(fixture.root, "capture.marker");
	const capture = `node -e "const fs=require('fs');if(!fs.existsSync('${marker}')){fs.writeFileSync('${marker}','');process.exit(1)}process.exit(0)"`;
	const { prove: _omitted, ...withoutProve } = PLAN;
	const plan: PlanContent = { ...withoutProve, capture: { command: capture } };
	const session = await started({
		fixture,
		plan,
		steps: [fauxAssistantMessage("RED wrote the failing spec."), fauxAssistantMessage("GREEN implemented the plan.")],
	});
	try {
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");

		const checks = await tasksOfKind(session, "espec.check.command");
		assert.equal(checks.items.length, 1, "the capture command became the one PROVE check");
		assert.equal((checks.items[0]?.input as { check: string }).check, "capture");
		const proof = await session.harness.snapshot(ProofDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.equal(proof?.verdict?.verdict, "passed");
		assert.equal(proof?.checks[0]?.check, "capture");
		assert.equal(proof?.checks[0]?.status, "passed");
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a plan with neither a prove suite nor a capture command settles a typed failure without inventing one", async () => {
	const backend = testBackend();
	const tasks = createWorkflowTasks(backend);
	const clock = createClock(START);
	const { harness, close } = await openMemory({
		registry: workflowRegistry({ planId: PLAN_ID, backend }),
		now: clock.now,
		models: fauxModel([]).models,
		env: sandboxEnv(backend),
	});
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	try {
		// PROVE is spawned directly: the normal loop cannot reach it without a capture command (RED fails closed first),
		// so this pins the phase's own fail-closed branch rather than a path the supervisor never takes.
		const taskId = await root.commit(
			(tx) =>
				tx.createTask(
					tasks.ProveTask,
					{ planId: PLAN_ID, attempt: 1 },
					{ ownership: { kind: "conversation" }, conversationId: root.id },
				),
			BACKGROUND_CONTEXT,
		);
		const record = await settled(harness, taskId);
		assert.equal(record.state.status, "terminal");
		const result =
			record.state.status === "terminal" && record.state.outcome.status === "completed"
				? (record.state.outcome.result as ProveResult)
				: undefined;
		assert.equal(result?.verdict, "inconclusive", "no evidence is a typed failure, never a passing proof");
		assert.match(result?.reason ?? "", /neither a prove suite nor a capture command/);
		assert.equal(result?.checks, 0);

		const proof = await harness.snapshot(ProofDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.deepEqual(proof?.verdict?.verdict, "inconclusive");
		assert.deepEqual(proof?.checks, [], "no command was invented");
		const checks = await root.commit((tx) => tx.scanTasks({ kind: "espec.check.command" }, 20), BACKGROUND_CONTEXT);
		assert.equal(checks.items.length, 0);
	} finally {
		await close();
		backend.dispose();
	}
});
