/**
 * The Phase-4 GREEN slice: the frozen approved plan, the audited coding pack, the fork-on-unanswered rule, the budget
 * park, and the supervisor's run receipt.
 *
 * Why: GREEN is the first phase that implements rather than proposes, so its acceptance is observed through the Harness —
 * the committed job document, the phase conversation's transcript and sections, the fork lineage, the `SandboxDoc`, and
 * the ToolAudit entries — never through sleeps or internals. The cases pin the decisions the slice makes: an amendment
 * committed after the spec gate cannot change a running job's instructions, a fresh GREEN conversation gets the frozen
 * plan, an unanswered attempt forks the previous conversation and keeps its `/src` worktree, a spent budget parks the
 * job with reason `budget`, and a successful attempt advances to PROVE with GREEN's conversation and `requestId`
 * recorded in `JobDoc.runs`.
 *
 * Depends on: `tests/helpers/harness.ts`, `graph.ts`, `clock.ts`, `faux.ts`, `tool.ts`, `backend.ts`, `plan.ts`, the
 * composition digest, and the state/workflow/context barrels. The fake backend keeps these cases about the engine; the GREEN workspace and the
 * frozen-plan barrier are test-local wrappers around it, not a second backend.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
	SystemEntry,
	UserEntry,
	type CommitChange,
	type Entry,
	type Harness,
} from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	JobDoc,
	PlanDoc,
	SandboxDoc,
	SpecApproval,
	StartRequest,
	ToolAudit,
	planSignalKey,
	type JobBackend,
	type PlanContent,
} from "../src/state/index.ts";
import { planDigest } from "../src/composition/plan-digest.ts";
import { testBackend } from "./helpers/backend.ts";
import { createClock } from "./helpers/clock.ts";
import { FAUX_MODEL, fauxModel } from "./helpers/faux.ts";
import { parkedIn } from "./helpers/graph.ts";
import { openMemory } from "./helpers/harness.ts";
import { PLAN, commitPlan, sandboxEnv, workflowRegistry } from "./helpers/plan.ts";
import { toolStep } from "./helpers/tool.ts";

const PLAN_ID = "cache-2026";
const START = Date.UTC(2026, 11, 9, 9);
/** The signal payload's digest is trusted as given until Phase 7 mints the real sha-256 in composition. */
const DIGEST = "digest-test";

/** A plan whose capture command fails, so RED's evidence passes and the job reaches the spec gate. */
const CAPTURE_FAILS: PlanContent = { ...PLAN, capture: { command: 'node -e "process.exit(1)"' } };

/** Open a session around `backend`, admit the plan, and return the pieces the cases drive. */
async function started(options: { backend: JobBackend; steps: Parameters<typeof fauxModel>[0] }) {
	const clock = createClock(START);
	const { harness, close } = await openMemory({
		registry: workflowRegistry({ planId: PLAN_ID, backend: options.backend }),
		now: clock.now,
		models: fauxModel(options.steps).models,
		env: sandboxEnv(options.backend),
	});
	const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: FAUX_MODEL } });
	const { jobTaskId } = await commitPlan({ root, planId: PLAN_ID, plan: CAPTURE_FAILS, now: clock.now });
	return { harness, close, root, jobTaskId, clock };
}

type Session = Awaited<ReturnType<typeof started>>;

/** Start the job and wait for the spec gate: RED has run, its capture passed, and the approval is next. */
async function toSpecGate(session: Session): Promise<void> {
	await parkedIn(session.harness, session.jobTaskId, "plan-gate");
	await session.harness.signal(
		session.jobTaskId,
		StartRequest,
		planSignalKey(PLAN_ID),
		{ by: "tester", at: session.clock.now() },
		BACKGROUND_CONTEXT,
	);
	await parkedIn(session.harness, session.jobTaskId, "spec-gate");
}

/** Approve the RED evidence: GREEN is next, and the approved plan is frozen in the advancing commit. */
async function approve(session: Session): Promise<void> {
	await toSpecGate(session);
	await session.harness.signal(
		session.jobTaskId,
		SpecApproval,
		planSignalKey(PLAN_ID),
		{ approved: true, planDigest: DIGEST, note: "ship it" },
		BACKGROUND_CONTEXT,
	);
}

/**
 * A test-only plan amendment mirroring the `amendPlan` verb Phase 7 will own: one commit rewriting `PlanDoc` content.
 * The plan seed is passed to `tx.doc` only because a session family requires one; the committed member already exists,
 * so the seed is ignored and only the content change is written.
 */
async function amendPlan(session: Session, plan: PlanContent): Promise<void> {
	await session.root.commit(async (tx) => {
		const doc = await tx.doc(PlanDoc, PLAN_ID, plan);
		doc.plan = plan;
		// The digest travels with the content it hashes, so a later freeze names these exact bytes.
		doc.planDigest = planDigest(plan);
		doc.amendedAt = session.clock.now();
	}, BACKGROUND_CONTEXT);
}

/**
 * A test-only barrier around the backend's `prepareJob`: GREEN's provisioning (the second call) waits until the suite
 * has committed its post-approval amendment, so "an amendment before GREEN's prompt" is a fact rather than a race.
 */
function barrierBeforeGreenPrepare(backend: JobBackend) {
	let calls = 0;
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	const wrapped: JobBackend = {
		...backend,
		async prepareJob(input) {
			calls += 1;
			if (calls === 2) {
				arrive();
				await released;
			}
			return backend.prepareJob(input);
		},
	};
	return { backend: wrapped, arrived, release };
}

/** The committed job document, as a watcher reads it. */
function jobDoc(session: Session) {
	return session.harness.snapshot(JobDoc, PLAN_ID, BACKGROUND_CONTEXT);
}

/** The phase conversation's committed entries, oldest first. */
async function entries(harness: Harness, conversationId: number): Promise<Entry[]> {
	const conversation = await harness.conversation(conversationId as never, BACKGROUND_CONTEXT);
	assert.ok(conversation !== undefined, "the phase conversation exists");
	const page = await conversation.entries({ order: "ascending" }, 200, undefined, BACKGROUND_CONTEXT);
	return page.items;
}

/** One rendered prompt section's text from a transcript's system entries. */
function sectionText(transcript: readonly Entry[], name: string): string {
	return transcript
		.flatMap((entry) =>
			SystemEntry.is(entry)
				? (entry.model ?? []).flatMap((message) => (message.role === "system" ? [message.sections?.[name] ?? ""] : []))
				: [],
		)
		.join("\n");
}

/** A user entry's text, or undefined for another entry kind. */
function userText(entry: Entry): string | undefined {
	if (!UserEntry.is(entry)) return undefined;
	const message = (entry.model ?? [])[0];
	if (message?.role !== "user") return undefined;
	if (typeof message.content === "string") return message.content;
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/** The committed audit entries of one phase conversation. */
function audits(transcript: readonly Entry[]) {
	return transcript.filter((entry) => ToolAudit.is(entry)).map((entry) => entry.data);
}

test("an amendment after the spec gate cannot change GREEN's frozen instructions, and GREEN's edits are audited", async () => {
	const gate = barrierBeforeGreenPrepare(testBackend());
	const session = await started({
		backend: gate.backend,
		steps: [
			fauxAssistantMessage("RED wrote the failing cache suite."),
			toolStep("write", { path: "src/session/cache.ts", content: "export const cache = new WeakMap();\n" }),
			fauxAssistantMessage("GREEN implemented the cache from the approved plan."),
		],
	});
	const amendedSummary = "AMENDED: rewrite the session store instead of adding a cache.";
	try {
		await approve(session);
		// GREEN's `prepare` is waiting on the barrier: the freeze already committed, GREEN's prompt has not been admitted.
		await gate.arrived;
		await amendPlan(session, { ...CAPTURE_FAILS, summary: amendedSummary });
		gate.release();

		await parkedIn(session.harness, session.jobTaskId, "promote-gate");
		const job = await jobDoc(session);
		assert.equal(job?.approvedPlan?.plan.summary, CAPTURE_FAILS.summary, "the spec gate froze the pre-amendment plan");
		assert.equal(job?.approvedPlan?.planDigest, planDigest(CAPTURE_FAILS), "the frozen receipt names the frozen bytes");
		assert.equal(job?.gates.spec?.approvedPlan?.planDigest, planDigest(CAPTURE_FAILS), "the gate receipt names the same freeze");

		const run = job?.runs.findLast((candidate) => candidate.phase === "green");
		assert.ok(run?.conversationId !== undefined, "the supervisor recorded GREEN's conversation");
		const transcript = await entries(session.harness, run.conversationId);
		const planSection = sectionText(transcript, "espec-plan");
		assert.match(planSection, new RegExp(CAPTURE_FAILS.summary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		assert.doesNotMatch(planSection, /AMENDED/, "the post-approval amendment never reached GREEN's context");
		const prompt = transcript.map(userText).find((text) => text?.includes("espec GREEN request"));
		assert.ok(prompt !== undefined, "GREEN answered an admitted GREEN prompt");

		const greenAudits = audits(transcript).filter((audit) => audit.phase === "green");
		assert.equal(greenAudits.length, 1, "one audited GREEN tool call");
		assert.equal(greenAudits[0]?.tool, "write");
		assert.deepEqual(greenAudits[0]?.arguments, {
			path: "src/session/cache.ts",
			content: "export const cache = new WeakMap();\n",
		});
	} finally {
		await session.close();
	}
});

test("an unanswered GREEN attempt retries in a fork of attempt 1 and keeps the same SandboxDoc", async () => {
	const backend = testBackend();
	const changes: CommitChange[] = [];
	let detach = () => {};
	const session = await started({
		backend,
		steps: [
			fauxAssistantMessage("RED wrote the failing cache suite."),
			fauxAssistantMessage(""),
			fauxAssistantMessage("GREEN implemented the cache on attempt two."),
		],
	});
	detach = session.harness.observeCommits(
		{
			advance(publication) {
				changes.push(...publication.changes);
			},
			end() {},
		},
	).detach;
	try {
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");
		const job = await jobDoc(session);
		const run = job?.runs.findLast((candidate) => candidate.phase === "green");
		assert.ok(run?.conversationId !== undefined);
		assert.equal(run.requestId, `espec.green:${PLAN_ID}:2`, "the settled attempt is GREEN's second");
		assert.equal(job?.attempts.green, 1, "the supervisor spent one GREEN run; GREEN spent its own two attempts");

		const second = await session.root.commit((tx) => tx.conversation(run.conversationId!), BACKGROUND_CONTEXT);
		const firstId = second?.parent?.conversationId;
		assert.ok(firstId !== undefined, "attempt 2 is a fork of attempt 1");

		const first = await session.harness.snapshot(SandboxDoc, firstId, BACKGROUND_CONTEXT);
		const forked = await session.harness.snapshot(SandboxDoc, run.conversationId, BACKGROUND_CONTEXT);
		assert.deepEqual(forked?.ref, first?.ref, "the fork resolves the same /src workspace");
		assert.equal(forked?.ref?.kind, "worktree");

		const authored = changes.filter(
			(change) =>
				change.type === "document" &&
				change.kind === "change" &&
				change.record.kind === "espec.sandbox" &&
				change.conversationId === firstId,
		);
		const copied = changes.filter(
			(change) =>
				change.type === "document.copy" && change.record.kind === "espec.sandbox" && change.conversationId === run.conversationId,
		);
		assert.equal(authored.length, 1, "the first GREEN conversation authored exactly one SandboxDoc");
		assert.equal(copied.length, 1, "the retry fork inherited that SandboxDoc as a copy");
	} finally {
		detach();
		await session.close();
	}
});

test("two unanswered GREEN attempts spend the budget and park the job with reason budget", async () => {
	const backend = testBackend();
	const session = await started({
		backend,
		steps: [
			fauxAssistantMessage("RED wrote the failing cache suite."),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
		],
	});
	try {
		await approve(session);
		const park = await parkedIn(session.harness, session.jobTaskId, "needs-human");
		assert.deepEqual(park.state.signals?.map((signal) => signal.signal), [
			"espec.human-intervention",
			"espec.retry-request",
		]);
		const job = await jobDoc(session);
		assert.deepEqual(job?.park, { round: 0, from: "green", reason: "budget" });
		assert.equal(job?.attempts.green, 1, "the supervisor spent one GREEN run");
		const run = job?.runs.findLast((candidate) => candidate.phase === "green");
		assert.equal(run?.requestId, `espec.green:${PLAN_ID}:2`, "the final submission is GREEN's second attempt");
	} finally {
		await session.close();
	}
});

test("a successful GREEN answers its prompt, advances to PROVE, and records its run in JobDoc.runs", async () => {
	const backend = testBackend();
	const session = await started({
		backend,
		steps: [
			fauxAssistantMessage("RED wrote the failing cache suite."),
			toolStep("write", { path: "src/session/cache.ts", content: "export const cache = new Map();\n" }),
			toolStep("run_tests", {}),
			fauxAssistantMessage("GREEN implemented the cache and ran the plan's command."),
		],
	});
	try {
		await approve(session);
		await parkedIn(session.harness, session.jobTaskId, "promote-gate");
		const job = await jobDoc(session);
		assert.equal(job?.phase, "promote-gate", "GREEN's completed run advanced to PROVE, whose stub reached the gate");
		assert.deepEqual(
			job?.runs.map((run) => run.phase),
			["red", "green", "prove"],
			"the supervisor spawned PROVE next, in loop order",
		);
		assert.equal(job?.proof?.verdict, "passed", "PROVE's stub joined after GREEN");
		const green = job?.runs.filter((run) => run.phase === "green");
		assert.equal(green?.length, 1);
		const run = green?.[0];
		assert.ok(run?.conversationId !== undefined, "JobDoc.runs holds GREEN's conversation");
		assert.equal(run.requestId, `espec.green:${PLAN_ID}:1`);
		assert.notEqual(run.endedAt, undefined, "the supervisor closed GREEN's run in the advancing commit");

		const transcript = await entries(session.harness, run.conversationId);
		const tools = audits(transcript)
			.filter((audit) => audit.phase === "green")
			.map((audit) => audit.tool);
		assert.deepEqual(tools, ["write", "run_tests"], "GREEN's progress check is a capability call, not a child check");
	} finally {
		await session.close();
	}
});
