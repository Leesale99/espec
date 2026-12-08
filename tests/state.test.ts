/**
 * The Phase 1 state vocabulary: derived gate keys, the plan seed's admission validator, the four families'
 * checkpoint policies and semantics, the entry validators, and the zone's import allowlist.
 *
 * Why: this zone is the typed truth every later phase stands on, so its invariants have to be asserted before a
 * task or a writer exists to exercise them. Each assertion is the mechanical half of a requirement: R-1.4 (one
 * entry-numbered key vocabulary, `planSignalKey` being entry 1), R-1.3 (a malformed seed is rejected with the
 * failing path and a well-formed one round-trips), R-1.1/R-1.2 (the §5 kind/scope/key and a pure `checkpointWhen`
 * on all four families), R-1.6 (missing `planDigest`/`kind` is a rejection, not a review finding), and the zone
 * table's import direction (`@earendil-works/pi-durable` root, `@earendil-works/pi-schema`, and own files only).
 *
 * Depends on: `src/state/index.ts` (the zone barrel) and `node:test`/`node:assert`/`node:fs`. It reads the zone's
 * own sources for the allowlist scan; it opens no session, no storage, and no clock.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	ABSENT_PLAN_SEED,
	GateDecisionValidator,
	JobDoc,
	PlanDoc,
	PlanSeedValidator,
	ProofDoc,
	ReconciliationEventValidator,
	SandboxDoc,
	attemptSignalKey,
	isUncommittedPlan,
	jobBranch,
	planSignalKey,
} from "../src/state/index.ts";

const STATE_DIR = fileURLToPath(new URL("../src/state", import.meta.url));

/**
 * One admitted plan, in the shape the seed accepts: a summary, ordered steps, a capture command, a prove suite with
 * both join modes, and a host workspace targeting `main`.
 */
const PLAN = {
	summary: "Add a last-write-wins cache to the session store and prove it with two checks.",
	steps: [
		{ action: "Add the cache module with an injectable clock.", files: ["src/session/cache.ts"] },
		{ action: "Wire the cache into the session store.", files: ["src/session/store.ts"] },
	],
	capture: { command: "pnpm test -- tests/session" },
	prove: [
		{ name: "typecheck", command: "pnpm typecheck", mode: "failFast" },
		{ name: "lint", command: "pnpm lint" },
	],
	workspace: { backend: "host", target: "main" },
};

test("gate keys are entry-numbered and derived from the planId alone", () => {
	const planId = "cache-2026";

	// Same inputs, same key: the verb and the sleeping gate derive the address independently, without coordination.
	assert.equal(planSignalKey(planId), planSignalKey(planId), "the plan key is deterministic");

	// §5's plan key IS the entry-1 key, by construction rather than by convention.
	assert.equal(attemptSignalKey(planId, 1), planSignalKey(planId), "the plan key is entry 1");

	// A re-opened gate must be addressable separately from the entry it replaces.
	assert.notEqual(attemptSignalKey(planId, 2), planSignalKey(planId), "entry 2 is a different key");

	// Distinct plans never collide, and every key names the plan it addresses.
	assert.notEqual(planSignalKey("cache-2026"), planSignalKey("cache-2027"), "planIds do not collide");
	assert.ok(planSignalKey(planId).includes(planId), "the plan key contains the planId");
	assert.ok(attemptSignalKey(planId, 7).includes(planId), "the attempt key contains the planId");

	// The job branch is the other planId-only derivation: no clock, no random suffix, so a rerun lands the same ref.
	assert.equal(jobBranch(planId), jobBranch(planId), "the job branch is deterministic");
	assert.ok(jobBranch(planId).includes(planId), "the job branch names the plan it belongs to");
	assert.notEqual(jobBranch(planId), jobBranch("cache-2027"), "distinct plans get distinct branches");
});

test("PlanSeed accepts an admitted plan and rejects a malformed one at the failing path", () => {
	// A complete plan validates, and re-reading the parsed value changes nothing: no coercion, no defaults, no loss.
	const admitted = PlanSeedValidator.validate(PLAN);
	assert.ok(admitted.ok, `the plan should validate: ${JSON.stringify(admitted.ok ? [] : admitted.errors)}`);
	if (admitted.ok) assert.deepEqual(admitted.value, PLAN, "a valid plan round-trips unchanged");

	// A capture without a command is the fail-closed case: RED would have nothing to run, so admission refuses it.
	const noCommand = PlanSeedValidator.validate({ ...PLAN, capture: {} });
	assert.ok(!noCommand.ok, "a capture without a command is rejected");
	if (!noCommand.ok) {
		assert.ok(
			noCommand.errors.some((error) => error.path === "/capture/command"),
			`the failing path is /capture/command: ${JSON.stringify(noCommand.errors)}`,
		);
	}

	// Objects are closed: an unknown field is a rejection, not a field the workflow silently ignores.
	const unknownKey = PlanSeedValidator.validate({ ...PLAN, sandbox: "vm" });
	assert.ok(!unknownKey.ok, "an unknown top-level key is rejected");
	if (!unknownKey.ok) {
		assert.ok(
			unknownKey.errors.some((error) => error.path === "/sandbox"),
			`the failing path is /sandbox: ${JSON.stringify(unknownKey.errors)}`,
		);
	}

	// A plan with no step is not a plan.
	const noSteps = PlanSeedValidator.validate({ summary: PLAN.summary, steps: [] });
	assert.ok(!noSteps.ok, "an empty step list is rejected");
	if (!noSteps.ok) {
		assert.ok(
			noSteps.errors.some((error) => error.path === "/steps"),
			`the failing path is /steps: ${JSON.stringify(noSteps.errors)}`,
		);
	}

	// The same cardinality rule applies to the strings a later phase would otherwise run or render empty.
	assert.ok(!PlanSeedValidator.validate({ summary: "", steps: PLAN.steps }).ok, "an empty summary is rejected");
	assert.ok(
		!PlanSeedValidator.validate({ summary: PLAN.summary, steps: [{ action: "" }] }).ok,
		"an empty step action is rejected",
	);
	assert.ok(
		!PlanSeedValidator.validate({ ...PLAN, capture: { command: "" } }).ok,
		"an empty capture command is rejected",
	);
	assert.ok(
		!PlanSeedValidator.validate({ ...PLAN, prove: [{ name: "lint", command: "" }] }).ok,
		"an empty prove command is rejected",
	);

	// Every optional field is genuinely optional: the minimal admitted plan is a summary and one step.
	assert.ok(
		PlanSeedValidator.validate({ summary: PLAN.summary, steps: [{ action: "Do the thing." }] }).ok,
		"capture, prove, and workspace are optional",
	);
});

test("the four doc families declare the §5 kind, scope, and key semantics", () => {
	// R-1.1: PlanDoc/JobDoc/ProofDoc are session families read by planId; a singleton or a conversation doc would
	// make the planId index and the freeze unreachable.
	for (const [family, kind] of [
		[PlanDoc, "espec.plan"],
		[JobDoc, "espec.job"],
		[ProofDoc, "espec.proof"],
	] as const) {
		assert.equal(family.definition.kind, kind, `${kind} keeps its persisted kind`);
		assert.equal(family.definition.scope, "session", `${kind} is session-scoped`);
		assert.equal(family.definition.family, true, `${kind} is a family keyed by planId`);
		assert.equal(family.definition.version, 1, `${kind} is version 1`);
	}

	// SandboxDoc is the one non-family: conversation scope, latest value, and the retry rule that keeps a workspace.
	assert.equal(SandboxDoc.definition.kind, "espec.sandbox");
	assert.equal(SandboxDoc.definition.scope, "conversation");
	assert.equal(SandboxDoc.definition.history, "latest");
	assert.equal(SandboxDoc.definition.fork, "current");
	assert.equal(SandboxDoc.definition.version, 1);
});

test("every doc family declares a pure checkpointWhen that decides a boolean", () => {
	// The value each family materializes for an absent member: `initial()` is pure, so a test reads it directly.
	const samples = [
		[
			"espec.plan",
			PlanDoc.definition.checkpointWhen,
			PlanDoc.definition.initial({ summary: PLAN.summary, steps: [{ action: "a" }] }),
		],
		["espec.job", JobDoc.definition.checkpointWhen, JobDoc.definition.initial({ planId: "cache-2026" })],
		["espec.proof", ProofDoc.definition.checkpointWhen, ProofDoc.definition.initial({ planId: "cache-2026" })],
		["espec.sandbox", SandboxDoc.definition.checkpointWhen, SandboxDoc.definition.initial()],
	] as const;

	for (const [kind, policy, value] of samples) {
		assert.equal(typeof policy, "function", `${kind} declares checkpointWhen`);

		// Three arguments, as the 1.8.0 definition shape requires: value, ops, and the replay info. A predicate that
		// read a clock or a store could not be called here at all, which is the purity the test can assert.
		assert.equal(typeof policy(value, [], { deltasSinceBase: 0 }), "boolean", `${kind} decides a boolean`);
		assert.equal(typeof policy(value, [], { deltasSinceBase: 64 }), "boolean", `${kind} decides a boolean past 64`);
		assert.equal(
			policy(value, [], { deltasSinceBase: 64 }),
			policy(value, [], { deltasSinceBase: 64 }),
			`${kind}'s decision is deterministic`,
		);
	}

	// The uncommitted-plan sentinel keeps a `commitPlan`-stamped member distinguishable from an absent one.
	const absent = PlanDoc.definition.initial(ABSENT_PLAN_SEED);
	assert.equal(isUncommittedPlan(absent), true, "an unseeded member reads as uncommitted");
	assert.equal(isUncommittedPlan({ jobTaskId: 7 as typeof absent.jobTaskId }), false, "a stamped member is committed");
});

test("entry validators reject a value missing a required field", () => {
	const decision = {
		planId: "cache-2026",
		verb: "approve",
		key: planSignalKey("cache-2026"),
		payload: { approved: true, planDigest: "sha256:abc" },
		planDigest: "sha256:abc",
	};

	assert.ok(GateDecisionValidator.validate(decision).ok, "a complete gate decision passes");

	const noDigest = GateDecisionValidator.validate({
		planId: decision.planId,
		verb: decision.verb,
		key: decision.key,
		payload: decision.payload,
	});
	assert.ok(!noDigest.ok, "a gate decision without planDigest is rejected (Z3)");
	if (!noDigest.ok) {
		assert.ok(
			noDigest.errors.some((error) => error.path === "/planDigest"),
			`the failing path is /planDigest: ${JSON.stringify(noDigest.errors)}`,
		);
	}

	// A payload recorded verbatim must still be one of the five signal shapes: the approval's own digest is required.
	assert.ok(
		!GateDecisionValidator.validate({ ...decision, payload: { approved: true } }).ok,
		"a spec approval payload without planDigest is rejected",
	);

	assert.ok(!GateDecisionValidator.validate({ ...decision, verb: "rollback" }).ok, "an unknown verb is rejected");

	const reconciliation = { planId: "cache-2026", kind: "landed-unreceipted", targetHead: "abc123", at: 1 };

	assert.ok(ReconciliationEventValidator.validate(reconciliation).ok, "a complete reconciliation event passes");
	assert.ok(
		ReconciliationEventValidator.validate({ planId: "cache-2026", kind: "landed-unreceipted", at: 1 }).ok === false,
		"a reconciliation event without targetHead is rejected",
	);

	const noKind = ReconciliationEventValidator.validate({ planId: reconciliation.planId, targetHead: "abc123", at: 1 });
	assert.ok(!noKind.ok, "a reconciliation event without kind is rejected");
	if (!noKind.ok) {
		assert.ok(
			noKind.errors.some((error) => error.path === "/kind"),
			`the failing path is /kind: ${JSON.stringify(noKind.errors)}`,
		);
	}
	assert.ok(
		!ReconciliationEventValidator.validate({ ...reconciliation, kind: "maybe" }).ok,
		"an unknown reconciliation kind is rejected",
	);
});

test("the state zone imports only pi-durable, pi-schema, and its own files", () => {
	// AGENTS.md's zone table, made runnable: the vocabulary may not reach storage, a task, a clock, or another zone,
	// because a shape is supposed to be readable without opening a session. Tests may reach module internals, so
	// the scan reads the sources rather than the import graph of this file.
	const allowed = new Set(["@earendil-works/pi-durable", "@earendil-works/pi-schema"]);
	const files = readdirSync(STATE_DIR, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
		.map((entry) => join(STATE_DIR, entry.name));

	assert.ok(files.length >= 7, `the zone should hold its seven files, found ${files.length}`);

	for (const file of files) {
		const source = readFileSync(file, "utf8");
		for (const specifier of importSpecifiers(source)) {
			if (specifier.startsWith("./")) continue;
			assert.ok(
				allowed.has(specifier),
				`${file} imports ${specifier}; the state zone may import only ${[...allowed].join(", ")} and ./siblings`,
			);
		}
	}
});

/**
 * The import specifiers of one source: static `import`/`export ... from`, bare `import "x"`, dynamic `import("x")`,
 * and `require("x")`. Lines that are whole comments are dropped first, so a file comment that names a module is not
 * mistaken for an import.
 */
function importSpecifiers(text: string): string[] {
	const code = text
		.split(/\r?\n/)
		.filter((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line))
		.join("\n");
	const found: string[] = [];
	for (const match of code.matchAll(/\b(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)["']([^"']+)["']/g)) {
		const specifier = match[1];
		if (specifier !== undefined) found.push(specifier);
	}
	return found;
}
