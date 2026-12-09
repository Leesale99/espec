/**
 * The Phase-3 RED slice: a fresh owned conversation configured from committed documents, a deterministic admitted
 * prompt, audited tools, the conversation-owned capture check, the fork-on-retry rule and the budget park.
 *
 * Why: RED is where the workflow first spends a model turn and produces evidence a human approves, so the acceptance is
 * observed through the Harness — the committed job document, the phase conversation's transcript, the terminal check
 * tasks, the git worktrees — never through sleeps or internals. The cases pin the decisions the slice makes: a fresh
 * conversation gets the plan section and an audited first tool call; the host backend refuses an unsafe planId and its
 * `/spec` worktree is real and path-scoped, including through a symlink planted in the base content; silence is a
 * failed attempt, not a retry; a
 * wrong capture forks the previous conversation into the same workspace; and a spent two-attempt budget parks with
 * reason `budget`.
 *
 * Depends on: `tests/helpers/harness.ts`, `graph.ts`, `clock.ts`, `faux.ts`, `tool.ts`, `backend.ts`, `git.ts`,
 * `plan.ts`, and the state/workflow barrels. The fake backend keeps the non-git cases about the engine; the host-backend
 * case uses `composition/backend-git.ts` and a real temporary repository.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { SystemEntry, ToolResultEntry, type CommitChange, type Harness } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { InvalidPlanId, createHostBackend } from "../src/composition/index.ts";
import {
	JobDoc,
	SandboxDoc,
	StartRequest,
	ToolAudit,
	jobBranch,
	planSignalKey,
	type JobBackend,
	type PlanContent,
} from "../src/state/index.ts";
import { testBackend } from "./helpers/backend.ts";
import { createClock } from "./helpers/clock.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { createGitFixture } from "./helpers/git.ts";
import { parkedIn } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);

/** A plan whose capture command exits with `code`: 1 is RED's expected failing suite, 0 a wrong (passing) capture. */
function planWithCapture(code: 0 | 1): PlanContent {
	return { ...PLAN, capture: { command: `node -e "process.exit(${code})"` } };
}

/** Open a session around `backend`, admit `plan`, start it, and return the pieces a case asserts on. */
async function started(options: {
	backend: JobBackend;
	plan: PlanContent;
	steps: Parameters<typeof fauxModel>[0];
	env?: Parameters<typeof openMemory>[0]["env"];
	/** Attach watches here: runs after the job parks in `plan-gate` and BEFORE `StartRequest`, so no commit is missed. */
	beforeStart?: (harness: Harness) => void;
}) {
	const clock = createClock(START);
	const { harness, close } = await openMemory({
		registry: workflowRegistry({ planId: PLAN_ID, backend: options.backend }),
		now: clock.now,
		models: fauxModel(options.steps).models,
		env: options.env ?? sandboxEnv(options.backend),
	});
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: options.plan, now: clock.now });
	await parkedIn(harness, jobTaskId, "plan-gate");
	options.beforeStart?.(harness);
	await harness.signal(jobTaskId, StartRequest, planSignalKey(PLAN_ID), { by: "tester", at: clock.now() }, BACKGROUND_CONTEXT);
	return { harness, close, root, jobTaskId, clock };
}

/** The committed job document, as a watcher reads it. */
function jobDoc(harness: Awaited<ReturnType<typeof started>>["harness"]) {
	return harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
}

/** The phase conversation's committed entries, oldest first. */
async function entries(harness: Awaited<ReturnType<typeof started>>["harness"], conversationId: number) {
	const conversation = await harness.conversation(conversationId as never, BACKGROUND_CONTEXT);
	assert.ok(conversation !== undefined, "the phase conversation exists");
	const page = await conversation.entries({ order: "ascending" }, 200, undefined, BACKGROUND_CONTEXT);
	return page.items;
}

/** Every terminal task of one kind, read in a commit because the Harness exposes no scan. */
async function tasksOfKind(harness: Awaited<ReturnType<typeof started>>["harness"], root: Awaited<ReturnType<typeof started>>["root"], kind: string) {
	return root.commit((tx) => tx.scanTasks({ kind }, 20), BACKGROUND_CONTEXT);
}

test("RED runs in a fresh conversation with the plan section, audits its first tool call, and journals capture before the spec gate", async () => {
	const backend = testBackend();
	const { harness, close, root, jobTaskId } = await started({
		backend,
		plan: planWithCapture(1),
		steps: [
			toolStep("write", { path: "tests/session/cache.test.ts", content: "test('cache', () => {});\n" }),
			fauxAssistantMessage("Wrote the failing cache suite."),
		],
	});
	try {
		await parkedIn(harness, jobTaskId, "spec-gate");
		const job = await jobDoc(harness);
		assert.ok(job !== undefined);
		const run = job.runs.find((candidate) => candidate.phase === "red");
		assert.ok(run?.conversationId !== undefined, "the supervisor recorded RED's conversation");
		const transcript = await entries(harness, run.conversationId);

		// The committed plan reaches the model as a section, not as inherited history: the system message declares it.
		const sections = transcript.flatMap((entry) =>
			SystemEntry.is(entry) ? (entry.model ?? []).flatMap((message) => (message.role === "system" ? [message.sections ?? {}] : [])) : [],
		);
		const planText = sections.map((section) => section["espec-plan"] ?? "").join("\n");
		assert.match(planText, new RegExp(PLAN.summary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the plan summary is rendered");
		assert.match(planText, /Add the cache module/, "the plan's steps are rendered");

		// The first tool call is journaled in the phase conversation, with the arguments the model sent.
		const audits = transcript.filter((entry) => ToolAudit.is(entry)).map((entry) => entry.data);
		assert.equal(audits.length, 1, "one audited tool call");
		assert.equal(audits[0]?.tool, "write");
		assert.equal(audits[0]?.phase, "red");
		assert.equal(audits[0]?.outcome.isError, false);
		assert.deepEqual(audits[0]?.arguments, { path: "tests/session/cache.test.ts", content: "test('cache', () => {});\n" });

		// The capture outcome is durable before the job reached the spec gate: a terminal check task with its verdict.
		const capture = await tasksOfKind(harness, root, "espec.check.capture");
		assert.equal(capture.items.length, 1, "one capture check ran");
		const settled = capture.items[0]?.state;
		assert.equal(settled?.status, "terminal");
		assert.equal(settled?.status === "terminal" ? settled.outcome.status : undefined, "completed");
		const result = settled?.status === "terminal" && settled.outcome.status === "completed" ? settled.outcome.result : undefined;
		assert.equal((result as { passed?: boolean } | undefined)?.passed, true, "the failing suite is RED's evidence");
	} finally {
		await close();
		backend.dispose();
	}
});

test("the host backend provisions the job branch and both worktrees at the base commit, and RED is confined to /spec", async () => {
	const fixture = createGitFixture();
	const backend = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	const { harness, close, jobTaskId } = await started({
		backend,
		plan: planWithCapture(1),
		steps: [
			// A write outside the declared workspace must fail, not silently escape.
			toolStep("write", { path: "../escaped.txt", content: "not allowed\n" }),
			fauxAssistantMessage("Wrote the suite inside /spec."),
		],
	});
	try {
		await parkedIn(harness, jobTaskId, "spec-gate");
		const job = await jobDoc(harness);
		const run = job?.runs.find((candidate) => candidate.phase === "red");
		assert.ok(run?.conversationId !== undefined);

		const sandbox = await harness.snapshot(SandboxDoc, run.conversationId, BACKGROUND_CONTEXT);
		assert.equal(sandbox?.ref?.kind, "worktree");
		const specPath = sandbox?.ref?.kind === "worktree" ? sandbox.ref.path : "";
		assert.equal(specPath, join(fixture.worktrees, PLAN_ID, "spec"), "RED's SandboxDoc names the /spec worktree");

		assert.equal(fixture.git(fixture.repository, ["rev-parse", `refs/heads/${jobBranch(PLAN_ID)}`]), fixture.base);
		assert.equal(fixture.git(specPath, ["rev-parse", "HEAD"]), fixture.base, "the /spec worktree is at the base commit");
		assert.equal(fixture.git(join(fixture.worktrees, PLAN_ID, "src"), ["rev-parse", "HEAD"]), fixture.base);
		assert.equal(existsSync(join(fixture.worktrees, PLAN_ID, "union")), true, "the union view exists too");

		// The write outside /spec was refused with the env's typed permission error, and nothing escaped.
		const transcript = await entries(harness, run.conversationId);
		const audit = transcript.filter((entry) => ToolAudit.is(entry)).map((entry) => entry.data).find((data) => data.tool === "write");
		assert.ok(audit !== undefined, "the refused write is audited");
		assert.equal(audit.outcome.isError, true);
		assert.match(audit.outcome.summary, /permission_denied/);
		assert.equal(existsSync(join(fixture.worktrees, PLAN_ID, "escaped.txt")), false, "the out-of-scope file was not written");
		const result = transcript.find((entry) => ToolResultEntry.is(entry));
		assert.ok(result !== undefined);
	} finally {
		await close();
		fixture.cleanup();
	}
});

test("the host backend refuses a planId that is not a safe path or ref segment", async () => {
	const fixture = createGitFixture();
	const backend = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	try {
		// The planId would become `<worktrees>/../escape` and `refs/heads/espec/../escape`; neither ever reaches git.
		await assert.rejects(backend.prepareJob({ planId: "../escape" }), InvalidPlanId);
		await assert.rejects(backend.prepareJob({ planId: "Cache 2026" }), InvalidPlanId);
		assert.equal(existsSync(join(fixture.worktrees, "..", "escape")), false, "nothing was created outside the root");
		// The admitted shape still provisions normally.
		const workspace = await backend.prepareJob({ planId: PLAN_ID });
		assert.equal(workspace.branch, jobBranch(PLAN_ID));
	} finally {
		fixture.cleanup();
	}
});

test("the /spec write scope resolves symlinks: a link out of the worktree cannot be written through", async () => {
	// The link is committed base content, so it exists in the worktree git checks out for RED; its target is a real file
	// outside the worktree, which a lexical scope check would happily truncate.
	const fixture = createGitFixture({ links: { escape: "outside.txt" } });
	const outside = join(fixture.root, "outside.txt");
	writeFileSync(outside, "outside the worktree\n", "utf8");
	const backend = createHostBackend({ repository: fixture.repository, worktrees: fixture.worktrees, base: fixture.base });
	const { harness, close, jobTaskId } = await started({
		backend,
		plan: planWithCapture(1),
		steps: [toolStep("write", { path: "escape", content: "overwritten through a link\n" }), fauxAssistantMessage("Wrote the suite.")],
	});
	try {
		await parkedIn(harness, jobTaskId, "spec-gate");
		const job = await jobDoc(harness);
		const run = job?.runs.find((candidate) => candidate.phase === "red");
		assert.ok(run?.conversationId !== undefined);
		const transcript = await entries(harness, run.conversationId);
		const audit = transcript
			.filter((entry) => ToolAudit.is(entry))
			.map((entry) => entry.data)
			.find((data) => data.tool === "write");
		assert.ok(audit !== undefined, "the refused write is audited");
		assert.equal(audit.outcome.isError, true);
		assert.match(audit.outcome.summary, /permission_denied/);
		assert.equal(readFileSync(outside, "utf8"), "outside the worktree\n", "the symlink's target is untouched");
	} finally {
		await close();
		fixture.cleanup();
	}
});

test("an answer with no assistant text does not retry: the job parks with reason failed", async () => {
	const backend = testBackend();
	const changes: CommitChange[] = [];
	let detach = () => {};
	const { harness, close, root, jobTaskId } = await started({
		backend,
		plan: planWithCapture(1),
		steps: [fauxAssistantMessage("")],
		beforeStart: (harness) => {
			detach = harness.observeCommits(
				{
					advance(publication) {
						changes.push(...publication.changes);
					},
					end() {},
				},
			).detach;
		},
	});
	try {
		const park = await parkedIn(harness, jobTaskId, "needs-human");
		assert.deepEqual(park.state.signals?.map((signal) => signal.signal), ["espec.human-intervention", "espec.retry-request"]);
		const job = await jobDoc(harness);
		assert.deepEqual(job?.park, { round: 0, from: "red", reason: "failed" });
		assert.equal(job?.attempts.red, 1, "the supervisor spent one phase attempt");
		assert.equal(job?.runs.filter((run) => run.phase === "red").length, 1);
		const run = job?.runs.find((candidate) => candidate.phase === "red");
		assert.equal(
			run?.requestId,
			`espec.red:${PLAN_ID}:1`,
			"silence never retried at RED's own level: the run's admitted requestId is attempt 1",
		);
		const authored = changes.filter(
			(change) => change.type === "document" && change.kind === "change" && change.record.kind === "espec.sandbox",
		);
		const copied = changes.filter(
			(change) => change.type === "document.copy" && change.record.kind === "espec.sandbox",
		);
		assert.equal(authored.length, 1, "the attempt wrote its one SandboxDoc");
		assert.equal(copied.length, 0, "silence forked no second attempt, so no SandboxDoc copy exists");
		const capture = await tasksOfKind(harness, root, "espec.check.capture");
		assert.equal(capture.items.length, 0, "no capture evidence is invented for an unanswered run");
	} finally {
		detach();
		await close();
		backend.dispose();
	}
});

test("a wrong capture retries in a fork of attempt 1, keeps the workspace, and writes exactly one SandboxDoc", async () => {
	const backend = testBackend();
	const clock = createClock(START);
	const changes: CommitChange[] = [];
	let detach = () => {};
	// Attempt 1 sees a passing suite (wrong capture); the marker makes attempt 2 see the expected failing suite.
	const plan: PlanContent = {
		...PLAN,
		capture: {
			command:
				'node -e "const fs=require(\'fs\'); if (fs.existsSync(\'capture.marker\')) process.exit(1); fs.writeFileSync(\'capture.marker\', \'\'); process.exit(0)"',
		},
	};
	const { harness, close, root, jobTaskId } = await started({
		backend,
		plan,
		steps: [fauxAssistantMessage("Attempt one wrote a passing suite."), fauxAssistantMessage("Attempt two wrote the failing suite.")],
		// Attached before `StartRequest`: RED's first authored SandboxDoc is committed after the signal, and a watcher
		// that attached later would miss it (a flake in one direction, a false pass in the other).
		beforeStart: (harness) => {
			detach = harness.observeCommits(
				{
					advance(publication) {
						changes.push(...publication.changes);
					},
					end() {},
				},
			).detach;
		},
	});
	try {
		await parkedIn(harness, jobTaskId, "spec-gate");
		const job = await jobDoc(harness);
		const run = job?.runs.find((candidate) => candidate.phase === "red");
		assert.ok(run?.conversationId !== undefined);
		assert.equal(run.requestId, `espec.red:${PLAN_ID}:2`, "the settled attempt is the second one");

		const second = await root.commit((tx) => tx.conversation(run.conversationId!), BACKGROUND_CONTEXT);
		const firstId = second?.parent?.conversationId;
		assert.ok(firstId !== undefined, "attempt 2 is a fork of attempt 1");

		const first = await harness.snapshot(SandboxDoc, firstId, BACKGROUND_CONTEXT);
		const forked = await harness.snapshot(SandboxDoc, run.conversationId, BACKGROUND_CONTEXT);
		assert.deepEqual(forked?.ref, first?.ref, "the fork resolves the same workspace");
		assert.equal(forked?.ref?.kind, "worktree");

		const authored = changes.filter(
			(change) => change.type === "document" && change.kind === "change" && change.record.kind === "espec.sandbox",
		);
		const copied = changes.filter(
			(change) => change.type === "document.copy" && change.record.kind === "espec.sandbox",
		);
		assert.equal(authored.length, 1, "exactly one SandboxDoc was written for the phase");
		assert.equal(copied.length, 1, "the fork inherited that SandboxDoc as a copy");

		const captures = await tasksOfKind(harness, root, "espec.check.capture");
		assert.equal(captures.items.length, 2, "one capture check per attempt");
	} finally {
		detach();
		await close();
		backend.dispose();
	}
});

test("a capture that never fails spends the two-attempt budget and parks the job with reason budget", async () => {
	const backend = testBackend();
	const { harness, close, root, jobTaskId } = await started({
		backend,
		plan: planWithCapture(0),
		steps: [fauxAssistantMessage("Attempt one."), fauxAssistantMessage("Attempt two.")],
	});
	try {
		await parkedIn(harness, jobTaskId, "needs-human");
		const job = await jobDoc(harness);
		assert.deepEqual(job?.park, { round: 0, from: "red", reason: "budget" });
		assert.equal(job?.attempts.red, 1, "the supervisor spent one phase attempt; RED spent its own two captures");
		assert.equal(job?.runs.filter((run) => run.phase === "red").length, 1);
		const captures = await tasksOfKind(harness, root, "espec.check.capture");
		assert.equal(captures.items.length, 2, "the budget was spent on exactly two capture checks");
		const run = job?.runs.find((candidate) => candidate.phase === "red");
		assert.equal(
			run?.requestId,
			`espec.red:${PLAN_ID}:2`,
			"the final submission is attempt 2: the budget spent RED's own second capture",
		);
	} finally {
		await close();
		backend.dispose();
	}
});
