/**
 * The Phase-6 PROMOTE slice: the one external effect over real git — the effect sandwich, the read-only resume, the
 * fail-closed divergence, and the abort handler's `effectStatus` journaled as `JobDoc.divergence`.
 *
 * Why: PROMOTE is the only place espec changes the world outside its own store, so a green suite must observe the real
 * repository (the branch, the merge commit, the merged tree), the committed `JobDoc` receipts, and the terminal child
 * record — never a mocked git. The landing order is asserted through a file both worktrees edit: `/spec` then `/src`
 * means GREEN's content wins, exactly the union overlay PROVE verified. The crash window is simulated by cutting the
 * process off with a durable block in `land`: the first Harness closes while the effect has landed but the receipt has
 * not committed, and a second Harness over the same SQLite file resumes the running task from the committed memos. That
 * is the same recovery shape a host restart produces (R-10.2's real kill is Phase 10's drill, not this suite). The
 * resume's first read-only probe is held open so the suite reads the reopened `JobDoc` before anything settles and
 * asserts the cut-off process committed no receipt; the recorded probe then proves the settle came from verification. The abort
 * window is deterministic through engine fact 6: `land` lands and then blocks, the test abort-marks the job and waits
 * until the promote child's durable abort mark is visible, then releases it; the run's next memo write is refused by
 * the abort mark, the invocation drains, and the abort handler performs the read-only verification.
 *
 * Depends on: `tests/helpers/harness.ts` (memory and SQLite), `graph.ts` (`parkedIn`/`settled`), `clock.ts`, `faux.ts`,
 * `tool.ts`, `git.ts` (the real repository fixture), `plan.ts` (the test-local admission and registry),
 * `composition/backend-git.ts` (the host backend under test), and the state/workflow barrels.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createHostBackend } from "../src/composition/index.ts";
import {
	JobDoc,
	PlanDoc,
	PromoteRequest,
	RetryRequest,
	SpecApproval,
	StartRequest,
	jobBranch,
	planSignalKey,
	type JobBackend,
	type PlanContent,
} from "../src/state/index.ts";
import { retryKey, type PromoteAbortResult } from "../src/workflow/index.ts";
import { createClock } from "./helpers/clock.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { createGitFixture, type GitFixture, type GitFixtureOptions } from "./helpers/git.ts";
import { parkedIn, settled } from "./helpers/graph.ts";
import { openMemory, openSqlite } from "./helpers/harness.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);
/** The signal payload's digest is trusted as given until Phase 7 mints the real sha-256 in composition. */
const DIGEST = "digest-test";
/** RED's expected evidence: the capture suite fails until GREEN makes it pass. */
const CAPTURE_FAILS = 'node -e "process.exit(1)"';
/** PROVE's evidence for the promote suites: nothing here is under test except that PROVE advanced. */
const PROVE_PASSES = [{ name: "noop", command: 'node -e "process.exit(0)"' }];

/** A plan whose capture fails (RED's evidence) and whose prove suite passes. */
function promotable(prove: PlanContent["prove"] = PROVE_PASSES): PlanContent {
	return { ...PLAN, capture: { command: CAPTURE_FAILS }, prove };
}

/** A git fixture whose initial branch is explicitly `main`, matching the plan's workspace target. */
function mainFixture(options: GitFixtureOptions = {}): GitFixture {
	const fixture = createGitFixture(options);
	fixture.git(fixture.repository, ["branch", "-M", "main"]);
	return fixture;
}

/** Script steps that write several files, then answer: one tool round per file, then the phase's answer. */
function writes(files: ReadonlyArray<readonly [string, string]>, answer: string) {
	return [...files.map(([path, content]) => toolStep("write", { path, content })), fauxAssistantMessage(answer)];
}

/** A live session around one backend, its admitted job, and the fixture it drives. */
type Session = Awaited<ReturnType<typeof started>>;

/** The options a started session takes; `backend` defaults to the host backend the fixture already backs. */
type StartOptions = {
	fixture: GitFixture;
	plan: PlanContent;
	steps: Parameters<typeof fauxModel>[0];
	/** A wrapper around the host backend (for the crash and abort windows); the host one is used when absent. */
	backend?: JobBackend;
	/** Open over `<dir>/session.sqlite` instead of memory, so the crash test can reopen the same session. */
	sqliteDir?: string;
};

/** Open a Harness around `backend`, admit `plan`, and return the handles a case drives. */
async function started(options: StartOptions) {
	const host = createHostBackend({
		repository: options.fixture.repository,
		worktrees: options.fixture.worktrees,
		base: options.fixture.base,
	});
	const backend = options.backend ?? host;
	const clock = createClock(START);
	const setup = {
		registry: workflowRegistry({ planId: PLAN_ID, backend }),
		now: clock.now,
		models: fauxModel(options.steps).models,
		env: sandboxEnv(backend),
	};
	const { harness, close } =
		options.sqliteDir === undefined ? await openMemory(setup) : await openSqlite(options.sqliteDir, setup);
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: options.plan, now: clock.now });
	return { harness, close, root, jobTaskId, clock, fixture: options.fixture, backend, host };
}

/** Start the admitted job so RED runs and the spec gate sleeps. */
async function start(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "plan-gate");
	await session.harness.signal(
		session.jobTaskId,
		StartRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester", at: session.clock.now() },
		BACKGROUND_CONTEXT,
	);
}

/** Approve at the spec gate so GREEN runs, PROVE passes, and the promote gate sleeps. */
async function approve(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "spec-gate");
	await session.harness.signal(
		session.jobTaskId,
		SpecApproval,
		planSignalKey(PLAN_ID),
		{ approved: true, planDigest: DIGEST },
		BACKGROUND_CONTEXT,
	);
}

/** Deliver `PromoteRequest` at the promote gate and wait for the landing child to be spawned (the job is waiting). */
async function promote(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "promote-gate");
	await session.harness.signal(
		session.jobTaskId,
		PromoteRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester" },
		BACKGROUND_CONTEXT,
	);
}

/** The committed job document, as a watcher reads it. */
function jobDoc(session: Session) {
	return session.harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
}

/** Every task of one kind, read in a commit because the Harness exposes no scan. */
async function tasksOfKind(session: Session, kind: string) {
	return session.root.commit((tx) => tx.scanTasks({ kind }, 50), BACKGROUND_CONTEXT);
}

/** `main`'s current commit. */
function mainHead(fixture: GitFixture): string {
	return fixture.git(fixture.repository, ["rev-parse", "main"]);
}

/** How many merge commits `main` carries: one per performed landing, never two. */
function mergeCount(fixture: GitFixture): number {
	return Number(fixture.git(fixture.repository, ["rev-list", "--merges", "--count", "main"]));
}

/** A bounded wait for a durable fact a suite must observe before releasing an effect (a 5s diagnostic ceiling). */
async function until(what: string, probe: () => Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		if (await probe()) return;
		if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

/**
 * A host backend whose effect/crash windows the suite controls.
 *
 * `block: "land"` lets the real landing complete and then holds the call until `release()`; `block: "prepare"` holds
 * `prepareJob` before any effect memo exists (the abort-before-effect window). `afterLand` runs between the real merge
 * and the block, which is where the probe-corruption case breaks the repository.
 */
function gatedBackend(
	host: JobBackend,
	options: { block: "land" | "prepare"; afterLand?: () => void },
): {
	backend: JobBackend;
	landed: Promise<void>;
	prepared: Promise<void>;
	/** Arm the `prepare` block only for the landing (RED/GREEN/PROVE call `prepareJob` too). */
	armPrepare: () => void;
	release: () => void;
} {
	const landed = Promise.withResolvers<void>();
	const prepared = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	let armedPrepare = false;
	const backend: JobBackend = {
		name: host.name,
		async prepareJob(input) {
			const workspace = await host.prepareJob(input);
			if (options.block === "prepare" && armedPrepare) {
				prepared.resolve();
				await gate.promise;
			}
			return workspace;
		},
		envFor: (ref) => host.envFor(ref),
		verify: (input) => host.verify(input),
		async land(input) {
			const result = await host.land(input);
			options.afterLand?.();
			landed.resolve();
			if (options.block === "land") await gate.promise;
			return result;
		},
		close: (ref) => host.close(ref),
	};
	return {
		backend,
		landed: landed.promise,
		prepared: prepared.promise,
		armPrepare: () => {
			armedPrepare = true;
		},
		release: () => gate.resolve(),
	};
}

/**
 * A host backend wrapper for the reopened Harness only: it records every read-only probe and holds the first one open.
 *
 * The crash window's second half is the resume, and its one claim is that the settlement came from verification, not
 * from a memo the first process never committed: holding the probe lets the suite read the job before that verification
 * settles it, and the recorded targets are the evidence that a probe happened at all.
 */
function probeGate(host: JobBackend): {
	backend: JobBackend;
	probed: Promise<void>;
	release: () => void;
	/** Each `verify` the resumed session asked for, in call order, by target. */
	probes: string[];
} {
	const probed = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const probes: string[] = [];
	let held = false;
	const backend: JobBackend = {
		name: host.name,
		prepareJob: (input) => host.prepareJob(input),
		envFor: (ref) => host.envFor(ref),
		async verify(input) {
			probes.push(input.target);
			if (!held) {
				held = true;
				probed.resolve();
				await gate.promise;
			}
			return host.verify(input);
		},
		land: (input) => host.land(input),
		close: (ref) => host.close(ref),
	};
	return { backend, probed: probed.promise, release: () => gate.resolve(), probes };
}

test("a clean landing applies /spec then /src to the branch, merges to main, and mints the promotion receipt", async () => {
	const fixture = mainFixture({ files: { "shared.txt": "base\n" } });
	const session = await started({
		fixture,
		plan: promotable(),
		steps: [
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
		],
	});
	const base = fixture.base;
	try {
		await start(session);
		await approve(session);
		await promote(session);
		const done = await settled(session.harness, session.jobTaskId);
		assert.equal(done.state.status, "terminal");
		assert.equal(done.state.outcome.status, "completed");

		const job = await jobDoc(session);
		assert.ok(job !== undefined);
		assert.equal(job.outcome, "proved");
		assert.ok(job.promotion !== undefined, "only a completed landing mints the receipt");
		assert.deepEqual(job.promotion, {
			branch: jobBranch(PLAN_ID),
			target: "main",
			tip: mainHead(fixture),
			preEffectTip: base,
			at: START,
		});

		// Both diffs are on the target, and GREEN's edit wins because `/src` is overlaid after `/spec`.
		assert.equal(fixture.git(fixture.repository, ["show", "main:spec.marker"]), "red wrote this");
		assert.equal(fixture.git(fixture.repository, ["show", "main:src.marker"]), "green wrote this");
		assert.equal(
			fixture.git(fixture.repository, ["show", "main:shared.txt"]),
			"green",
			"the landing order is the union overlay's /spec-then-/src order",
		);
		assert.equal(mergeCount(fixture), 1, "one merge commit records the landing");
		assert.equal(mainHead(fixture), job.promotion.tip);

		// The landing child is conversation-owned in GREEN's committed conversation, not a task-owned child.
		const green = job.runs.findLast((run) => run.phase === "green");
		assert.ok(green?.conversationId !== undefined);
		const promotes = await tasksOfKind(session, "espec.promote");
		assert.equal(promotes.items.length, 1);
		assert.equal(promotes.items[0]?.conversationId, green.conversationId);
		assert.equal(promotes.items[0]?.owner, undefined, "a conversation-owned landing has no task owner");
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a diverged target fails closed: main is untouched and the job parks promote-unsatisfied", async () => {
	const fixture = mainFixture();
	const session = await started({
		fixture,
		plan: promotable(),
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		await start(session);
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");

		// Somebody else advances main after PROVE passed but before the landing.
		session.clock.advance(1);
		fixture.git(fixture.repository, ["commit", "--allow-empty", "-m", "main moved elsewhere"]);
		const moved = mainHead(fixture);
		assert.notEqual(moved, fixture.base);

		await promote(session);
		await parkedIn(session.harness, session.jobTaskId, "needs-human");
		const job = await jobDoc(session);
		assert.deepEqual(job?.park, { round: 0, from: "promote", reason: "promote-unsatisfied" });
		assert.equal(job?.promotion, undefined, "a refused landing mints no receipt");
		assert.equal(mainHead(fixture), moved, "the refused landing left the moved target untouched");
		assert.equal(mergeCount(fixture), 0);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a crash after the merge but before the receipt resumes by verification with no second merge", async () => {
	const fixture = mainFixture();
	const dir = join(fixture.root, "session");
	mkdirSync(dir, { recursive: true });
	const host = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	const gated = gatedBackend(host, { block: "land" });
	const resumed = probeGate(host);
	const session = await started({
		fixture,
		plan: promotable(),
		backend: gated.backend,
		sqliteDir: dir,
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	let reopened: Awaited<ReturnType<typeof openSqlite>> | undefined;
	try {
		await start(session);
		await approve(session);
		await promote(session);

		// The effect lands, then the invocation is cut off before the receipt/outcome commits: close while `land` holds.
		await gated.landed;
		const merged = mainHead(fixture);
		assert.equal(mergeCount(fixture), 1, "the real landing happened before the cut-off");
		const begun = Promise.withResolvers<void>();
		session.harness.subscribeClose(() => begun.resolve());
		const closing = session.close();
		await begun.promise;
		gated.release();
		await closing;

		// A second Harness over the same durable session recovers the running promote and resumes it. Its first step is the
		// read-only probe, held here so the lost outcome is observed before verification settles it.
		const clock = createClock(START);
		reopened = await openSqlite(dir, {
			registry: workflowRegistry({ planId: PLAN_ID, backend: resumed.backend }),
			now: clock.now,
			models: fauxModel([]).models,
			env: sandboxEnv(resumed.backend),
		});
		const plan = await reopened.harness.snapshot(PlanDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(plan !== undefined);
		await resumed.probed;

		// The first process got the merge committed but never the outcome: the durable job carries no receipt yet, so the
		// resume below can only settle by verification. This is the assertion a close-semantics change would break.
		const atReopen = await reopened.harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(atReopen !== undefined);
		assert.equal(atReopen.promotion, undefined, "the cut-off process never committed a promotion receipt");
		const waiting = await reopened.harness.getTask(plan.jobTaskId, BACKGROUND_CONTEXT);
		assert.notEqual(waiting?.state.status, "terminal", "the job is still waiting on the resumed landing");
		assert.deepEqual(resumed.probes, ["main"], "the resume probed the target before settling anything");

		resumed.release();
		const done = await settled(reopened.harness, plan.jobTaskId);
		assert.equal(done.state.outcome.status, "completed");

		const job = await reopened.harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
		assert.ok(job !== undefined);
		assert.equal(job.outcome, "proved");
		assert.ok(job.promotion !== undefined);
		assert.equal(job.promotion.tip, merged, "the receipt reconstructs the observed target head");
		assert.equal(job.promotion.preEffectTip, fixture.base);
		assert.equal(mergeCount(fixture), 1, "the resume verified instead of merging a second time");
		assert.equal(mainHead(fixture), merged);
		assert.equal(resumed.probes.length, 1, "the one settle came from one read-only probe");
	} finally {
		await reopened?.close();
		await session.close().catch(() => undefined);
		fixture.cleanup();
	}
});

test("an abort after the merge settles the child landed and journals the divergence on the job", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	const gated = gatedBackend(host, { block: "land" });
	const session = await started({
		fixture,
		plan: promotable(),
		backend: gated.backend,
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await gated.landed;
		const merged = mainHead(fixture);

		// The job is waiting on the promote child; its checkpoint names it.
		const waiting = await session.harness.getTask(session.jobTaskId, BACKGROUND_CONTEXT);
		assert.equal(waiting?.state.status, "waiting");
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined);

		const aborting = session.harness.abortTask(session.jobTaskId, BACKGROUND_CONTEXT);
		// The cascade marks the conversation-owned landing; only then is the blocked effect released.
		await until("the promote child's durable abort mark", async () => {
			const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		await aborting;
		const done = await settled(session.harness, session.jobTaskId);
		assert.equal(done.state.outcome.status, "aborted");

		// The child's own abort handler ran first and recorded `landed`.
		const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
		assert.equal(record?.state.status, "terminal");
		const outcome = record?.state.status === "terminal" ? record.state.outcome : undefined;
		assert.equal(outcome?.status, "aborted");
		const result = outcome?.status === "aborted" ? (outcome.result as PromoteAbortResult) : undefined;
		assert.equal(result?.effectStatus, "landed");
		assert.equal(result?.verification?.kind, "landed-unreceipted");

		const job = await jobDoc(session);
		assert.ok(job !== undefined);
		assert.equal(job.outcome, "aborted");
		assert.equal(job.promotion, undefined, "an aborted promote never mints a receipt");
		assert.ok(job.divergence !== undefined, "a landed abort leaves the divergence record");
		assert.equal(job.divergence.kind, "landed-unreceipted");
		assert.equal(job.divergence.targetHead, merged);
		assert.equal(job.divergence.sourceTip, fixture.git(fixture.repository, ["rev-parse", jobBranch(PLAN_ID)]));
		assert.equal(job.divergence.at, START);
		assert.equal(mergeCount(fixture), 1);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("an abort before the effect settles not-landed, mints no receipt, and records no divergence", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	const gated = gatedBackend(host, { block: "prepare" });
	const session = await started({
		fixture,
		plan: promotable(),
		backend: gated.backend,
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		await start(session);
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");
		// PROVE's prepare was ordinary; only the landing's prepare is held open for the abort-before-effect window.
		gated.armPrepare();
		await promote(session);
		await gated.prepared;

		const waiting = await session.harness.getTask(session.jobTaskId, BACKGROUND_CONTEXT);
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined);
		const aborting = session.harness.abortTask(session.jobTaskId, BACKGROUND_CONTEXT);
		await until("the promote child's durable abort mark", async () => {
			const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		await aborting;
		await settled(session.harness, session.jobTaskId);

		const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
		const outcome = record?.state.status === "terminal" ? record.state.outcome : undefined;
		const result = outcome?.status === "aborted" ? (outcome.result as PromoteAbortResult) : undefined;
		assert.equal(result?.effectStatus, "not-landed");

		const job = await jobDoc(session);
		assert.equal(job?.outcome, "aborted");
		assert.equal(job?.promotion, undefined);
		assert.equal(job?.divergence, undefined, "nothing landed, so there is nothing to diverge");
		assert.equal(mainHead(fixture), fixture.base, "the target never moved");
		assert.equal(mergeCount(fixture), 0);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("an abort whose git probes fail settles unknown and records the divergence rather than a guess", async () => {
	const fixture = mainFixture();
	const host = createHostBackend({
		repository: fixture.repository,
		worktrees: fixture.worktrees,
		base: fixture.base,
	});
	const gated = gatedBackend(host, {
		block: "land",
		afterLand: () => {
			// The landing happened, then the repository became unreadable before the receipt committed.
			rmSync(join(fixture.repository, ".git"), { recursive: true, force: true });
		},
	});
	const session = await started({
		fixture,
		plan: promotable(),
		backend: gated.backend,
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		await start(session);
		await approve(session);
		await promote(session);
		await gated.landed;

		const waiting = await session.harness.getTask(session.jobTaskId, BACKGROUND_CONTEXT);
		const child = waiting?.state.status === "waiting" ? waiting.state.on[0] : undefined;
		assert.ok(child !== undefined);
		const aborting = session.harness.abortTask(session.jobTaskId, BACKGROUND_CONTEXT);
		await until("the promote child's durable abort mark", async () => {
			const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
			return record?.abortRequested === true;
		});
		gated.release();
		await aborting;
		await settled(session.harness, session.jobTaskId);

		const record = await session.harness.getTask(child, BACKGROUND_CONTEXT);
		const outcome = record?.state.status === "terminal" ? record.state.outcome : undefined;
		const result = outcome?.status === "aborted" ? (outcome.result as PromoteAbortResult) : undefined;
		assert.equal(result?.effectStatus, "unknown");
		assert.equal(result?.verification?.kind, "unknown");

		const job = await jobDoc(session);
		assert.equal(job?.outcome, "aborted");
		assert.equal(job?.promotion, undefined);
		assert.equal(job?.divergence?.kind, "unknown");
		assert.equal(job?.divergence?.targetHead, "", "the unreadable target is recorded as unread, never guessed");
	} finally {
		await session.close();
		fixture.cleanup();
	}
});

test("a failed proof retried from the park then promoted mints the terminal receipt", async () => {
	const fixture = mainFixture();
	// The check fails once, then passes: the marker lives outside the worktrees so the union overlay cannot erase it.
	const marker = join(fixture.root, "proof.marker");
	const flaky = `node -e "const fs=require('fs');if(!fs.existsSync('${marker}')){fs.writeFileSync('${marker}','');process.exit(1)}process.exit(0)"`;
	const session = await started({
		fixture,
		plan: promotable([{ name: "flaky", command: flaky }]),
		steps: [
			...writes([["spec.marker", "red\n"]], "RED wrote the failing spec."),
			...writes([["src.marker", "green\n"]], "GREEN implemented the plan."),
		],
	});
	try {
		await start(session);
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "needs-human");
		const parked = await jobDoc(session);
		assert.equal(parked?.park?.reason, "failed");
		const round = parked?.park?.round ?? 0;

		await session.harness.signal(
			session.jobTaskId,
			RetryRequest,
			retryKey(PLAN_ID, round),
			{ scope: "prove" },
			BACKGROUND_CONTEXT,
		);
		await promote(session);
		await settled(session.harness, session.jobTaskId);

		const job = await jobDoc(session);
		assert.ok(job !== undefined);
		assert.equal(job.outcome, "proved");
		assert.equal(job.proof?.verdict, "passed");
		assert.equal(job.proof?.attempt, 2, "the promoted proof is the terminal attempt");
		assert.ok(job.promotion !== undefined);
		assert.equal(job.promotion.tip, mainHead(fixture));
		assert.equal(mergeCount(fixture), 1);
	} finally {
		await session.close();
		fixture.cleanup();
	}
});
