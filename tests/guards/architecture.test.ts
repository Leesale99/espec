/**
 * Architecture guards — the AGENTS.md zone contract as named, runnable assertions over `src/`.
 *
 * What: rule 10's import allowlist per zone (the vocabulary zone from Phase 1, the workflow zone from Phase 2), the
 * ownership assertions that land with the first code to cross each boundary: rule 1 (tasks defined only in
 * `workflow/`, `espec.` names, `version` + `migrate`), rule 2 (the `JobDoc` and `ProofDoc` writers), rule 3 (external
 * verification commands only under `workflow/checks/`, plus the two sanctioned sites), rule 4 (tools/sections/hooks only
 * in `context/`), rule 6 (git only behind the job backend; `composition/reconcile.ts` reads through `backend.verify` and
 * is the sole `ReconciliationEvent` writer), rule 9 (`signals:` only in the park helpers and the sanctioned phase answer
 * sleep, and no `until` anywhere in `src/`), rule 10 (the ui zone's import allowlist: plain values and barrels only), and
 * rule 11 (`background: true` nowhere in `src/`).
 * Why: the contract's import direction and sole-writer rules decay silently under ordinary edits, so a boundary needs an
 * assertion that fails on violation instead of a convention a reviewer must remember. Each rule below is one
 * `node:test` case named after its rule and subject, so a red run names the broken boundary. Phase 9 completes the suite
 * (the remaining zones, the line-ceiling and comment proxies, and the AST upgrade of the sole-writer and import checks);
 * this file is the seed those additions land in, and the matchers below are named helpers so the upgrade replaces a
 * function instead of every assertion.
 *
 * Scope: every `.ts` file under `src/`, read with `node:fs` — the same type-stripped sources the tests import. Every
 * scan here is a text proxy: a specifier built at run time (`import("./" + name)`) is invisible to it, a document family
 * reached through an alias (`const j = job; j.park = …`) is invisible to the sole-writer scan, and a string containing a
 * comment marker can confuse the comment stripper. Review owns what a proxy cannot see; Phase 9's AST pass closes the two
 * holes named in design §10. Depends on: `node:fs`, `node:path`, `node:test`, `node:assert`. Consumers: `pnpm test` and
 * every reviewer of `src/`.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const STATE = join(SRC, "state");
const UI = join(SRC, "ui");
const WORKFLOW = join(SRC, "workflow");

/** One source file, read once: where it is, and what it says. */
type Source = {
	/** Absolute path. */
	readonly path: string;
	/** `src/`-relative path with forward slashes, for messages. */
	readonly rel: string;
	readonly text: string;
};

/** Every TypeScript source directly in `directory`, sorted so failures read identically on every run. */
function sourcesUnder(directory: string, prefix: string): Source[] {
	return readdirSync(directory, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
		.map((entry) => {
			const path = join(directory, entry.name);
			return { path, rel: `${prefix}${entry.name}`, text: readFileSync(path, "utf8") };
		})
		.sort((left, right) => left.rel.localeCompare(right.rel));
}

/** Every TypeScript source under `directory`, recursively — `workflow/checks/` is a module of its own. */
function sourcesDeep(directory: string, prefix: string): Source[] {
	const found: Source[] = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) found.push(...sourcesDeep(path, `${prefix}${entry.name}/`));
		else if (entry.isFile() && entry.name.endsWith(".ts")) {
			found.push({ path, rel: `${prefix}${entry.name}`, text: readFileSync(path, "utf8") });
		}
	}
	return found.sort((left, right) => left.rel.localeCompare(right.rel));
}

/** One source's code with its comments removed: prose that names a token is not the token. */
function codeOf(text: string): string {
	return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * The import specifiers of one source: static `import`/`export ... from`, bare `import "x"`, dynamic `import("x")`,
 * and CommonJS `require("x")`. Whole-comment lines are dropped first, so prose that names a module is not an import.
 * `createRequire(...)` is surfaced as a synthetic specifier no zone allows: it builds a require whose argument is a
 * path, never a module specifier, so nothing static can see what it loads.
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
	if (/\bcreateRequire\s*\(/.test(code)) found.push("createRequire:<dynamic>");
	return found;
}

/**
 * Whether one specifier is inside the vocabulary zone's allowlist: pi-durable's root entry point, pi-schema, and
 * the zone's own `./` files (module internals; other zones meet state through the barrel). Everything else — a
 * sibling zone, `pi-durable/storage/*`, `node:*`, `proper-lockfile`, or `createRequire` — is a violation, because
 * a shape must be readable without opening a session, taking a lock, or reading a clock.
 */
function isAllowedStateImport(specifier: string): boolean {
	if (specifier === "@earendil-works/pi-durable" || specifier === "@earendil-works/pi-schema") return true;
	return specifier.startsWith("./") && !specifier.includes("../");
}

/**
 * Whether one specifier is inside the workflow zone's allowlist: pi-durable's root (never `/storage`, which only
 * composition may open), pi-schema, the state barrel, and the zone's own files. The state barrel is at `../state/` from
 * `workflow/` and `../../state/` from `workflow/checks/`.
 */
function isAllowedWorkflowImport(specifier: string): boolean {
	if (specifier === "@earendil-works/pi-durable" || specifier === "@earendil-works/pi-schema") return true;
	if (specifier === "../state/index.ts" || specifier === "../../state/index.ts") return true;
	// The workflow zone renders phase context through the context barrel; no workflow file reaches into context internals.
	if (specifier === "../context/index.ts") return true;
	return specifier.startsWith("./") && !specifier.includes("../");
}

/**
 * Whether one specifier is inside the ui zone's allowlist: the state and composition barrels, and the zone's own files.
 * Nothing else — not `pi-durable` (a projection must not name the engine), not `pi-durable/storage/*`, not `node:*`, and
 * not `workflow/` — because a projection receives plain boundary values and verb *names* from composition and reads no
 * committed document, watch, or task itself (rule 7/R-8.1).
 */
function isAllowedUiImport(specifier: string): boolean {
	if (specifier === "../state/index.ts" || specifier === "../composition/index.ts") return true;
	return specifier.startsWith("./") && !specifier.includes("../");
}

/**
 * A sleep deadline the guard refuses: an `until` property on a committed sleeping state, or a direct `sleepUntil(` call.
 * Deliberately narrow — a computed property key (`{ ["until"]: t }`), a deadline assembled in a variable, or an alias
 * to `sleepUntil` is invisible to it, so review owns those. The token scan is comment-stripped like every matcher here,
 * because prose naming `until` is not a deadline.
 */
const UNTIL = /\buntil\s*:|\bsleepUntil\s*\(/;

/**
 * The files allowed to mention the `JobDoc` family: its definition, its re-export, the supervisor's writers, and the
 * sanctioned readers. `context/sections.ts` only *reads* `JobDoc` through the `DocumentReader` in a render,
 * `composition/reconcile.ts` only reads it with `harness.snapshot()` to reconcile promotion receipts and divergence, and
 * `composition/dashboard-source.ts` only reads it through `observeDoc` to render a frame; rule 2 constrains writers, so
 * the mention allowlist names the readers outside the workflow zone.
 */
const JOB_DOC_FILES = new Set([
	"state/job.ts",
	"state/index.ts",
	"workflow/job.ts",
	"workflow/needs-human.ts",
	"workflow/phase-runs.ts",
	"context/sections.ts",
	"composition/reconcile.ts",
	// The controller verbs read the committed job with `harness.snapshot()` to validate the phase a verb addresses
	// (R-7.3) and the committed park round the retry/intervention keys derive from; they never write it.
	"composition/controller.ts",
	// The dashboard source reads the committed job through `observeDoc` to render a frame; it never writes it (Phase 8).
	"composition/dashboard-source.ts",
]);

/**
 * A command execution the guard refuses outside the three sanctioned sites: a `child_process` import, or one of node's
 * exec/spawn entry points. Deliberately narrow — it catches the spellings a real executor uses, and review owns the rest.
 * `context/run-tests.ts` matches through `env.exec(`, `composition/backend-git.ts` through its git runner.
 */
const EXECUTION = /child_process|\bexecSync\b|\bexecFileSync\b|\bexecFile\b|\b(?:exec|spawn|fork)\s*\(/;

/**
 * The files allowed to mention the `PlanDoc` family: its definition and re-export, the two admission verbs that write
 * it, the one sanctioned cross-family read in the spec gate, and the readers that render or reconcile it. Rule 2 makes
 * the verbs the sole writers; the mention allowlist names every legitimate reader so a surprise file fails the guard.
 */
const PLAN_DOC_FILES = new Set([
	"state/plan.ts",
	"state/index.ts",
	// The one sanctioned cross-family read: the spec gate re-reads the plan inside the commit that freezes it (Z3/R-7.6).
	"workflow/job.ts",
	// The commitPlan/amendPlan writers; the gate verbs read the plan only to digest it inside their own commits.
	"composition/controller.ts",
	// Reconciliation reads the workspace of each admitted plan to probe its target.
	"composition/reconcile.ts",
	// The dashboard source renders the plan summary from the committed plan document, through `observeDoc` (Phase 8).
	"composition/dashboard-source.ts",
	// The plan section renders the committed plan for every phase conversation.
	"context/sections.ts",
]);

/**
 * The files allowed to mention the `ProofDoc` family: its definition, its re-export, PROVE (its sole writer), the
 * supervisor, which only names the family kind in the proof receipt, and the dashboard source, which reads the verdict
 * through `observeDoc` when no receipt is joined yet.
 */
const PROOF_DOC_FILES = new Set([
	"state/proof.ts",
	"state/index.ts",
	"workflow/prove.ts",
	"workflow/job.ts",
	// The dashboard source reads the proof verdict through `observeDoc` when the job has joined no receipt yet (Phase 8).
	"composition/dashboard-source.ts",
]);

/** The two self-verification executors outside `workflow/checks/` that AGENTS.md sanctions (rule 3/4). */
const EXECUTION_EXCEPTIONS = new Set(["context/run-tests.ts", "composition/backend-git.ts"]);

/**
 * The files allowed to mention the `ReconciliationEvent` entry: its definition and re-export, its sole writer, and the
 * dashboard source, which reads the newest verdict recorded for a plan — a read, never an append. The abort handler
 * records the same verdict shape on `JobDoc.divergence`, never an entry, so it is not on this list.
 */
const RECONCILIATION_EVENT_FILES = new Set([
	"state/entries.ts",
	"state/index.ts",
	"composition/reconcile.ts",
	"composition/dashboard-source.ts",
]);

/**
 * A durable entry write the dashboard source must never carry: an entry append, or a commit that could carry one.
 * Deliberately narrow — an append reached through a locally aliased `tx`, a family token held in a variable, or a helper
 * that writes on the caller's behalf is invisible to this scan, so review owns those; the spellings a real writer uses
 * are not. The source reads the entry kind through `ReconciliationEvent.is(...)`, which this pattern does not match.
 */
const ENTRY_WRITE = /\.appendEntry\s*\(|\.commit\s*\(|\btx\.(?:set|appendEntry|signal|createTask)\s*\(/;

/**
 * The admission boundary's engine entry points: opening storage, the session lock, opening a Harness, delivering a
 * signal, and creating a task. Rule 3 (admission half) and rule 4 (signal half) are text proxies over these tokens;
 * `composition/` is the only zone allowed to open or signal, and `controller.ts` alone may create a task at admission.
 */
const ENGINE_ADMISSION = /\bopenNodeSqliteStorage\b|pi-durable\/storage|\bproper-lockfile\b|\bHarness\s*\.\s*open\s*\(/;
const SIGNAL_DELIVERY = /\btx\.signal\s*\(|\bharness\.signal\s*\(/;
const TASK_CREATION = /\btx\.createTask\s*\(|\bharness\.createTask\s*\(/;

/** The one hasher (rule 7): the plan digest's canonical-JSON sha-256. */
const HASHING = /\bcreateHash\b|\bsha256\b/;
const DIGEST_FILE = "composition/plan-digest.ts";

/** The files that may admit a plan: the controller's `commitPlan` is the one sanctioned `createTask` at admission. */
const ADMISSION_FILE = "composition/controller.ts";

/** The files that invoke an external command or process, by the narrow proxy `EXECUTION` describes. */
function executionOffenders(sources: readonly Source[]): string[] {
	return sources
		.filter(
			(source) =>
				EXECUTION.test(codeOf(source.text)) &&
				!source.rel.startsWith("workflow/checks/") &&
				!EXECUTION_EXCEPTIONS.has(source.rel),
		)
		.map((source) => source.rel);
}

/** The sanctioned phase sleep on `SubmissionSettled`: RED from Phase 3, GREEN joining in Phase 4. */
const PHASE_SIGNAL_SLEEPS = ["workflow/green.ts", "workflow/red.ts"] as const;

/**
 * A tool, section, or hook definition. The zone contract puts all three in `context/`; the matcher names the builder
 * calls a real definition uses, and review owns a definition assembled under another name.
 */
const DEFINITION = /\bdefineTool\s*\(|\bsection\s*\(|\bhook\s*\(|\bwrapTool\s*\(/;

test("rule 10 (state): src/state/ imports only pi-durable's root, pi-schema, and its own files", () => {
	const zone = sourcesUnder(STATE, "state/");
	assert.ok(zone.length > 0, "the vocabulary zone should have sources to scan");

	const violations = zone.flatMap((source) =>
		importSpecifiers(source.text)
			.filter((specifier) => !isAllowedStateImport(specifier))
			.map((specifier) => `src/${source.rel} imports ${JSON.stringify(specifier)}`),
	);

	assert.deepEqual(
		violations,
		[],
		`the state zone may import only @earendil-works/pi-durable, @earendil-works/pi-schema, and ./siblings:\n${violations.join("\n")}`,
	);
});

test("rule 10 (workflow): src/workflow/ imports only pi-durable's root, pi-schema, the state barrel, and its own files", () => {
	const zone = sourcesDeep(WORKFLOW, "workflow/");
	assert.ok(zone.length > 0, "the workflow zone should have sources to scan");

	const violations = zone.flatMap((source) =>
		importSpecifiers(source.text)
			.filter((specifier) => !isAllowedWorkflowImport(specifier))
			.map((specifier) => `src/${source.rel} imports ${JSON.stringify(specifier)}`),
	);

	assert.deepEqual(
		violations,
		[],
		`the workflow zone may import only @earendil-works/pi-durable, @earendil-works/pi-schema, the state and context barrels, and ./siblings:\n${violations.join("\n")}`,
	);
});

test("rule 10 (ui): src/ui/ imports only its own files plus the state and composition barrels", () => {
	const zone = sourcesUnder(UI, "ui/");
	assert.ok(zone.length > 0, "the projection zone should have sources to scan");

	const violations = zone.flatMap((source) =>
		importSpecifiers(source.text)
			.filter((specifier) => !isAllowedUiImport(specifier))
			.map((specifier) => `src/${source.rel} imports ${JSON.stringify(specifier)}`),
	);

	assert.deepEqual(
		violations,
		[],
		`the ui zone may import only ./siblings, ../state/index.ts, and ../composition/index.ts; never pi-durable, storage, or workflow:\n${violations.join("\n")}`,
	);

	// The zone names the engine nowhere, not merely in an import: the ui suite owns R-8.1's boundary proxy, and this
	// covers every ui file — a projection is plain values, so no Harness, document watch, or observer token appears.
	for (const source of zone) {
		assert.doesNotMatch(
			codeOf(source.text),
			/@earendil-works\/pi-durable|pi-durable\/storage|\bHarness\b|\bwatchDoc\b|\bobserveDoc\b/,
			`src/${source.rel} names no engine object: the source supplies plain values`,
		);
	}
});

test("rule 1: tasks are defined only in src/workflow/, are `espec.`-prefixed, and declare version + migrate", () => {
	const all = sourcesDeep(SRC, "");
	const definitions = all.filter((source) => /\bdefineTask\b/.test(codeOf(source.text)));
	assert.ok(definitions.length >= 5, "the supervisor and its four phase tasks are defined");

	// The proxy asserts a file-level property: one definition per file is the file-shape rule, so each file that names
	// `defineTask` must be a workflow file whose task name, version and migration are present.
	const outside = definitions.filter((source) => !source.rel.startsWith("workflow/")).map((source) => `src/${source.rel}`);
	assert.deepEqual(outside, [], "defineTask appears only under src/workflow/");

	const names = definitions.flatMap((source) =>
		[...codeOf(source.text).matchAll(/\bname:\s*"([^"]+)"/g)].map((match) => match[1] ?? ""),
	);
	assert.ok(names.length >= definitions.length, "every definition names its task kind");
	assert.deepEqual(
		names.filter((name) => !/^espec\./.test(name)),
		[],
		"every task name is `espec.`-prefixed",
	);

	const incomplete = definitions
		.filter((source) => !/\bversion:\s*\d+/.test(codeOf(source.text)) || !/\bmigrate\s*[:(]/.test(codeOf(source.text)))
		.map((source) => `src/${source.rel}`);
	assert.deepEqual(
		incomplete,
		[],
		`every definition declares \`version\` and a \`migrate\` (identity stubs are required, Z7):\n${incomplete.join("\n")}`,
	);
});

test("rule 2 (JobDoc): the family is mentioned only by its definition and the supervisor's writers", () => {
	const all = sourcesDeep(SRC, "");
	const mentioning = all.filter((source) => /\bJobDoc\b/.test(codeOf(source.text))).map((source) => source.rel);
	assert.ok(mentioning.length > 0, "the family is defined and written somewhere");
	const outside = mentioning.filter((rel) => !JOB_DOC_FILES.has(rel));
	assert.deepEqual(
		outside,
		[],
		`JobDoc is written only by workflow/job.ts, workflow/phase-runs.ts and workflow/needs-human.ts; context/sections.ts, composition/reconcile.ts, composition/controller.ts, and composition/dashboard-source.ts may read it:\n${outside.join("\n")}`,
	);

	// The readers outside the zone read with `snapshot()` or an observer only: composition never `tx.doc()`s the
	// supervisor's document.
	for (const rel of [
		"context/sections.ts",
		"composition/reconcile.ts",
		"composition/controller.ts",
		"composition/dashboard-source.ts",
	]) {
		const reader = all.find((source) => source.rel === rel);
		assert.ok(reader !== undefined, `${rel} exists`);
		assert.doesNotMatch(codeOf(reader.text), /tx\.doc\(\s*JobDoc/, `${rel} reads JobDoc with snapshot(), never tx.doc()`);
	}

	// Proxies stop here: an alias (`const job = …; job.park = …`) is not detected, and Phase 9's AST pass owns it.
	assert.ok(mentioning.includes("workflow/job.ts"), "the supervisor still writes the family");
});

test("rule 2 (PlanDoc): the family is mentioned only by its writers, its sanctioned reader, and its projections", () => {
	const all = sourcesDeep(SRC, "");
	const mentioning = all.filter((source) => /\bPlanDoc\b/.test(codeOf(source.text))).map((source) => source.rel);
	assert.ok(mentioning.length > 0, "the family is defined and written somewhere");
	const outside = mentioning.filter((rel) => !PLAN_DOC_FILES.has(rel));
	assert.deepEqual(
		outside,
		[],
		`PlanDoc is written by the admission verbs and read only by workflow/job.ts, composition/reconcile.ts, composition/dashboard-source.ts, and context/sections.ts:\n${outside.join("\n")}`,
	);

	// The sanctioned pair: admission writes through tx.doc(), the spec gate reads through the same transaction API inside
	// the commit that freezes the plan. Every other mention reads with snapshot() or names the family type.
	const writers = all
		.filter((source) => /tx\.doc\(\s*PlanDoc/.test(codeOf(source.text)))
		.map((source) => source.rel);
	assert.deepEqual(
		writers.sort(),
		["composition/controller.ts", "workflow/job.ts"],
		`tx.doc(PlanDoc) appears only in the admission verbs and the spec gate:\n${writers.join("\n")}`,
	);

	// Proxies stop here: a document family reached through an alias is invisible to this scan, and Phase 9's AST pass
	// owns the alias hole; review owns the rest.
	assert.ok(mentioning.includes("composition/controller.ts"), "the admission verbs still write the family");
});

test("rule 2 (ProofDoc): the family is written only by workflow/prove.ts", () => {
	const all = sourcesDeep(SRC, "");
	const mentioning = all.filter((source) => /\bProofDoc\b/.test(codeOf(source.text))).map((source) => source.rel);
	assert.ok(mentioning.length > 0, "the family is defined and written somewhere");
	const outside = mentioning.filter((rel) => !PROOF_DOC_FILES.has(rel));
	assert.deepEqual(
		outside,
		[],
		`ProofDoc is written only by workflow/prove.ts; workflow/job.ts may name the family kind in its receipt, and composition/dashboard-source.ts reads it through observeDoc:\n${outside.join("\n")}`,
	);

	// Proxies stop here: an alias (`const proof = await tx.doc(ProofDoc, …); proof.verdict = …`) is not detected, and
	// Phase 9's AST pass owns it.
	assert.ok(mentioning.includes("workflow/prove.ts"), "PROVE still writes the family");
});

test("rule 4: tools, sections, and hooks are defined only in src/context/", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = all
		.filter((source) => !source.rel.startsWith("context/") && DEFINITION.test(codeOf(source.text)))
		.map((source) => `src/${source.rel}`);
	assert.deepEqual(
		offenders,
		[],
		`defineTool/section/hook/wrapTool appear only under src/context/:
${offenders.join("\n")}`,
	);
});

test("rule 5: external commands execute only in workflow/checks/ and the two sanctioned sites", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = executionOffenders(all);
	assert.deepEqual(
		offenders,
		[],
		`external commands appear only under workflow/checks/, context/run-tests.ts, and composition/backend-git.ts:\n${offenders.join("\n")}`,
	);
});

test("rule 3: external verification commands execute only in workflow/checks/ and the two sanctioned sites", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = executionOffenders(all);
	assert.deepEqual(
		offenders,
		[],
		`external verification commands appear only under workflow/checks/, context/run-tests.ts, and composition/backend-git.ts:\n${offenders.join("\n")}`,
	);

	// PROVE's executor is the new check: if it ever stopped running the command itself, rule 3 would be vacuous.
	const command = all.find((source) => source.rel === "workflow/checks/command.ts");
	assert.ok(command !== undefined, "the command check exists");
	assert.match(codeOf(command.text), EXECUTION, "the command check is the external executor PROVE spawns");
	for (const rel of EXECUTION_EXCEPTIONS) {
		assert.ok(
			all.some((source) => source.rel === rel && EXECUTION.test(codeOf(source.text))),
			`the sanctioned executor ${rel} still runs its command`,
		);
	}
});

test("rule 6: git's probes live only in the job backend; reconcile reads through backend.verify and is the sole ReconciliationEvent writer", () => {
	const all = sourcesDeep(SRC, "");
	const reconcile = all.find((source) => source.rel === "composition/reconcile.ts");
	assert.ok(reconcile !== undefined, "the reconciliation observer exists");

	// The observer reaches git only through the port: no executor token, no backend-git import, no node builtin import.
	assert.equal(
		EXECUTION.test(codeOf(reconcile.text)),
		false,
		"reconcile.ts runs no command: its probes are the JobBackend's read-only verify",
	);
	assert.match(codeOf(reconcile.text), /\.verify\s*\(/, "reconcile.ts probes through `backend.verify`");
	assert.deepEqual(
		importSpecifiers(reconcile.text).filter(
			(specifier) => specifier !== "@earendil-works/pi-durable" && specifier !== "../state/index.ts",
		),
		[],
		"reconcile.ts imports only pi-durable's root and the state barrel (the port), never backend-git or a node executor",
	);

	const mentioning = all
		.filter((source) => /\bReconciliationEvent\b/.test(codeOf(source.text)))
		.map((source) => source.rel);
	const outside = mentioning.filter((rel) => !RECONCILIATION_EVENT_FILES.has(rel));
	assert.deepEqual(
		outside,
		[],
		`ReconciliationEvent is written only by composition/reconcile.ts (state/entries.ts defines it):\n${outside.join("\n")}`,
	);
	assert.ok(mentioning.includes("composition/reconcile.ts"), "the observer still writes the entry");

	// The allowlist says the dashboard source may *mention* the entry; this says it only reads it. Proxies stop here: an
	// append reached through an alias or a helper is invisible to the token scan, so review still owns what it cannot see.
	const dashboard = all.find((source) => source.rel === "composition/dashboard-source.ts");
	assert.ok(dashboard !== undefined, "the dashboard source exists");
	assert.equal(
		ENTRY_WRITE.test(codeOf(dashboard.text)),
		false,
		"the dashboard source reads ReconciliationEvent; it never appends or commits one",
	);
	assert.match(
		codeOf(dashboard.text),
		/ReconciliationEvent\.is\s*\(/,
		"the dashboard source reads the entry kind, so the no-write assertion is not vacuous",
	);

	// Proxies stop here: a dynamically built specifier or an executor hidden behind an alias is invisible to this scan,
	// and Phase 9's AST pass owns the import allowlist; review owns the rest.
});

test("rule 9: only the park helpers and the sanctioned phase answer sleep commit `signals`", () => {
	const zone = sourcesDeep(WORKFLOW, "workflow/");
	const holders = zone.filter((source) => /\bsignals\s*:/.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		holders,
		["workflow/needs-human.ts", ...PHASE_SIGNAL_SLEEPS].sort(),
		"gateSleep/parkForHuman own every gate and park sleep; the phase tasks alone may sleep on an answer",
	);

	// Tighten the phase exception: each phase's one sleep is on the built-in settled signal, never on a gate/park token.
	for (const rel of PHASE_SIGNAL_SLEEPS) {
		const phase = zone.find((source) => source.rel === rel);
		assert.ok(phase !== undefined, `the ${rel} definition exists`);
		const sleptTokens = [...codeOf(phase.text).matchAll(/\b([A-Z][A-Za-z]+)\.key\s*\(/g)].map((match) => match[1] ?? "");
		assert.deepEqual(
			[...new Set(sleptTokens)],
			["SubmissionSettled"],
			`${rel}'s only signals-carrying sleep is the phase answer on SubmissionSettled`,
		);
	}
});

test("rule 9 (no deadlines): no src/ sleeping state carries `until` and nothing calls `sleepUntil(`", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = all.filter((source) => UNTIL.test(codeOf(source.text))).map((source) => `src/${source.rel}`);
	assert.deepEqual(
		offenders,
		[],
		`gates and parks are signals-only (Z2 deferred, D26): no deadline may be committed or scheduled:\n${offenders.join("\n")}`,
	);
});

test("rule 11: `background: true` appears exactly once in src/, in the controller's commitPlan", () => {
	const all = sourcesDeep(SRC, "");
	const anchors = all.filter((source) => /background\s*:\s*true/.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		anchors,
		[ADMISSION_FILE],
		`the one sanctioned background anchor is the controller's commitPlan creating espec.job (R-7.2):\n${anchors.join("\n")}`,
	);

	// The anchor is a property of admission, not of the tree: it is the token that creates the job, so the file that
	// carries it must also be the one file that creates a task at admission.
	const controller = all.find((source) => source.rel === ADMISSION_FILE);
	assert.ok(controller !== undefined, "the controller exists");
	const created = [...codeOf(controller.text).matchAll(/tx\.createTask\s*\(/g)];
	assert.equal(created.length, 1, "commitPlan creates exactly one task: the job");
	assert.match(codeOf(controller.text), /background\s*:\s*true/, "and that creation is the background anchor");

	// Admission creates nothing else: the only task-creating file in the zone is the controller.
	const creators = all
		.filter((source) => source.rel.startsWith("composition/") && TASK_CREATION.test(codeOf(source.text)))
		.map((source) => source.rel);
	assert.deepEqual(creators, [ADMISSION_FILE], "composition creates tasks only in the controller's commitPlan");
});

test("rule 3 (admission): storage, the session lock, and Harness.open live only in src/composition/", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = all
		.filter((source) => ENGINE_ADMISSION.test(codeOf(source.text)) && !source.rel.startsWith("composition/"))
		.map((source) => `src/${source.rel}`);
	assert.deepEqual(
		offenders,
		[],
		`only composition/ may import pi-durable/storage, take the session lock, or open a Harness:\n${offenders.join("\n")}`,
	);

	// Inside the zone the seam is single too: one file opens storage, one file takes the lock, one file opens the Harness.
	const rels = (token: RegExp) => all.filter((source) => token.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		rels(/\bopenNodeSqliteStorage\b|pi-durable\/storage/),
		["composition/session.ts"],
		"one file opens the session's storage",
	);
	assert.deepEqual(
		rels(/\bproper-lockfile\b/),
		["composition/proper-lockfile.d.ts", "composition/session.ts"],
		"one file takes the session's lock (plus its ambient types)",
	);
	assert.deepEqual(
		rels(/\bHarness\s*\.\s*open\s*\(/),
		["composition/main.ts"],
		"one file opens the Harness: the open order",
	);

	// Proxies stop here: a specifier built at run time (`import("./" + name)`) is invisible, and Phase 9's AST import
	// pass owns the allowlist; review owns what neither sees.
});

test("rule 4 (signals): hand signals are delivered only from src/composition/controller.ts", () => {
	const all = sourcesDeep(SRC, "");
	const senders = all.filter((source) => SIGNAL_DELIVERY.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		senders,
		[ADMISSION_FILE],
		`the controller's verbs are the only signal senders (R-7.4):\n${senders.join("\n")}`,
	);

	const controller = all.find((source) => source.rel === ADMISSION_FILE);
	assert.ok(controller !== undefined, "the controller exists");
	const code = codeOf(controller.text);
	assert.match(code, /tx\.signal\s*\(/, "the verbs deliver through tx.signal");
	for (const token of ["StartRequest", "SpecApproval", "PromoteRequest", "RetryRequest", "HumanIntervention"]) {
		assert.match(code, new RegExp(`\\b${token}\\b`), `${token} is delivered by a verb`);
	}

	// Proxies stop here: an alias to `tx.signal` or a signal delivered under another name is invisible to this scan.
});

test("rule 7: sha-256 is computed only in src/composition/plan-digest.ts, and every verb's decision carries a digest", () => {
	const all = sourcesDeep(SRC, "");
	const hashers = all.filter((source) => HASHING.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		hashers,
		[DIGEST_FILE],
		`one digest implementation, called only by the controller verbs (R-7.4):\n${hashers.join("\n")}`,
	);

	const digest = all.find((source) => source.rel === DIGEST_FILE);
	assert.ok(digest !== undefined, "the digest module exists");
	assert.match(codeOf(digest.text), /planDigest/, "it exports the digest function");

	// Every `GateDecision` the controller journals carries the digest it read or wrote in that commit: the shape is
	// checked at the writer by the compiled validator, so the proxy asserts the writer names it.
	const controller = all.find((source) => source.rel === ADMISSION_FILE);
	assert.ok(controller !== undefined, "the controller exists");
	assert.match(codeOf(controller.text), /planDigest\s*\(/, "the verbs compute the plan digest");
	assert.match(codeOf(controller.text), /GateDecisionValidator\.validate/, "the journaled decision is validated");
});
