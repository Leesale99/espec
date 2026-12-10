/**
 * Architecture guards — the AGENTS.md zone contract as named, runnable assertions over `src/`.
 *
 * What: rule 10's import allowlist per zone (the vocabulary zone from Phase 1, the workflow zone from Phase 2), the
 * ownership assertions that land with the first code to cross each boundary: rule 1 (tasks defined only in
 * `workflow/`, `espec.` names, `version` + `migrate`), rule 2 (the `JobDoc` and `ProofDoc` writers), rule 3 (external
 * verification commands only under `workflow/checks/`, plus the two sanctioned sites), rule 4 (tools/sections/hooks only
 * in `context/`), rule 6 (git only behind the job backend; `composition/reconcile.ts` reads through `backend.verify` and
 * is the sole `ReconciliationEvent` writer), rule 9 (`signals:` only in the park helpers and the sanctioned phase answer
 * sleep, and no `until` anywhere in `src/`), and rule 11 (`background: true` nowhere in `src/`).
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
 * A sleep deadline the guard refuses: an `until` property on a committed sleeping state, or a direct `sleepUntil(` call.
 * Deliberately narrow — a computed property key (`{ ["until"]: t }`), a deadline assembled in a variable, or an alias
 * to `sleepUntil` is invisible to it, so review owns those. The token scan is comment-stripped like every matcher here,
 * because prose naming `until` is not a deadline.
 */
const UNTIL = /\buntil\s*:|\bsleepUntil\s*\(/;

/**
 * The files allowed to mention the `JobDoc` family: its definition, its re-export, the supervisor's writers, and the
 * sanctioned readers. `context/sections.ts` only *reads* `JobDoc` through the `DocumentReader` in a render, and
 * `composition/reconcile.ts` only reads it with `harness.snapshot()` to reconcile promotion receipts and divergence;
 * rule 2 constrains writers, so the mention allowlist names the readers outside the workflow zone.
 */
const JOB_DOC_FILES = new Set([
	"state/job.ts",
	"state/index.ts",
	"workflow/job.ts",
	"workflow/needs-human.ts",
	"workflow/phase-runs.ts",
	"context/sections.ts",
	"composition/reconcile.ts",
]);

/**
 * A command execution the guard refuses outside the three sanctioned sites: a `child_process` import, or one of node's
 * exec/spawn entry points. Deliberately narrow — it catches the spellings a real executor uses, and review owns the rest.
 * `context/run-tests.ts` matches through `env.exec(`, `composition/backend-git.ts` through its git runner.
 */
const EXECUTION = /child_process|\bexecSync\b|\bexecFileSync\b|\bexecFile\b|\b(?:exec|spawn|fork)\s*\(/;

/**
 * The files allowed to mention the `ProofDoc` family: its definition, its re-export, PROVE (its sole writer), and the
 * supervisor, which only names the family kind in the proof receipt.
 */
const PROOF_DOC_FILES = new Set([
	"state/proof.ts",
	"state/index.ts",
	"workflow/prove.ts",
	"workflow/job.ts",
]);

/** The two self-verification executors outside `workflow/checks/` that AGENTS.md sanctions (rule 3/4). */
const EXECUTION_EXCEPTIONS = new Set(["context/run-tests.ts", "composition/backend-git.ts"]);

/**
 * The files allowed to mention the `ReconciliationEvent` entry: its definition and re-export, and its sole writer. The
 * abort handler records the same verdict shape on `JobDoc.divergence`, never an entry, so it is not on this list.
 */
const RECONCILIATION_EVENT_FILES = new Set([
	"state/entries.ts",
	"state/index.ts",
	"composition/reconcile.ts",
]);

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
		`JobDoc is written only by workflow/job.ts, workflow/phase-runs.ts and workflow/needs-human.ts; context/sections.ts and composition/reconcile.ts may read it:\n${outside.join("\n")}`,
	);

	// Proxies stop here: an alias (`const job = …; job.park = …`) is not detected, and Phase 9's AST pass owns it.
	assert.ok(mentioning.includes("workflow/job.ts"), "the supervisor still writes the family");
});

test("rule 2 (ProofDoc): the family is written only by workflow/prove.ts", () => {
	const all = sourcesDeep(SRC, "");
	const mentioning = all.filter((source) => /\bProofDoc\b/.test(codeOf(source.text))).map((source) => source.rel);
	assert.ok(mentioning.length > 0, "the family is defined and written somewhere");
	const outside = mentioning.filter((rel) => !PROOF_DOC_FILES.has(rel));
	assert.deepEqual(
		outside,
		[],
		`ProofDoc is written only by workflow/prove.ts; workflow/job.ts may name the family kind in its receipt:\n${outside.join("\n")}`,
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

test("rule 11: `background: true` appears nowhere in src/ until the controller's commitPlan owns the anchor", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = all.filter((source) => /background\s*:\s*true/.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		offenders,
		[],
		`the one sanctioned anchor is the test-local commitPlan today; Phase 7 flips this to exactly one, in composition/controller.ts:\n${offenders.join("\n")}`,
	);
});
