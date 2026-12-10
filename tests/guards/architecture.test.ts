/**
 * Architecture guards — the AGENTS.md zone contract as named, runnable assertions over `src/`.
 *
 * What: rules 1–11 as named `node:test` cases. Rule 2 (sole writers) and rule 10's import allowlist are an AST pass on
 * the `typescript` compiler API, so an alias (`const j = job; j.park = …`, `const t = tx; t.doc(JobDoc, …)`) is a
 * violation rather than a review note, and an in-place mutation (`job.runs.push(…)`, `Object.assign(job, …)`,
 * `delete job.park`) is a write. Every other rule is a named text proxy: rule 1 (storage/lock/`Harness.open` and signal
 * delivery only at admission), rule 3 (tasks only in `workflow/`, `espec.` names, version + real migration for a bump;
 * external verification commands only under `workflow/checks/` plus the sanctioned sites; git behind the job backend;
 * reconciliation through `backend.verify`; sha-256 only in `composition/plan-digest.ts`), rule 4
 * (tools/sections/hooks only in `context/`), rule 5 (evidence checks are conversation-owned child tasks journaled
 * before a gate reads them), rule 6 (phase context is built from committed documents, never inherited history), rule 7
 * (UIs are projections: no engine object, no write), rule 8 (no `??=` partial document writes — the proxy for writes
 * only inside commits), rule 9 (only the park helpers and the sanctioned phase answer sleep carry `signals`; no
 * `until`), rule 10's import/file-shape proxies (downward imports through barrels, 500-line ceiling, ≥2-line intent
 * comment naming dependents, one heading per file), and rule 11 (`background: true` only on the controller's admission
 * anchor, bound to the `JobTask` creation).
 * Why: the contract's import direction and sole-writer rules decay silently under ordinary edits, so a boundary needs an
 * assertion that fails on violation instead of a convention a reviewer must remember. Each rule below is one
 * `node:test` case named after its rule and subject, so a red run names the broken boundary; the registry test makes a
 * deleted rule fail the run, and every matcher is also exercised on a conforming and a violating snippet.
 *
 * Scope: every `.ts` file under `src/`, read with `node:fs` and parsed with the pinned `typescript` package. The AST
 * rules see aliases through local variable declarations and mutation calls; the text proxies keep their documented
 * limits (a receiver bound through a call, a specifier built at run time, prose that confuses the comment stripper), and
 * review owns what they cannot see. The file-shape proxies are deliberately cheap text checks — review owns whether the
 * prose is faithful and whether two paragraphs hide a second intent.
 * Depends on: `node:fs`, `node:path`, `node:os`, `node:test`, `node:assert`, `typescript`. Consumers: `pnpm test` and
 * every reviewer of `src/`.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as ast from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const COMPOSITION = join(SRC, "composition");
const CONTEXT = join(SRC, "context");
const STATE = join(SRC, "state");
const UI = join(SRC, "ui");
const WORKFLOW = join(SRC, "workflow");

/** The rule ids the suite promises to assert; a rule deleted from the file makes the registry test fail. */
const RULES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
type RuleId = (typeof RULES)[number];

const registeredRules = new Set<RuleId>();

/** Register one named assertion for a rule id, so the registry can prove every rule still has a test. */
function ruleTest(id: RuleId, title: string, body: () => void): void {
	registeredRules.add(id);
	test(`rule ${id}: ${title}`, body);
}

/** One source file, read once: where it is, and what it says. */
type Source = {
	/** Absolute path. */
	readonly path: string;
	/** `src/`-relative path with forward slashes, for messages. */
	readonly rel: string;
	readonly text: string;
};

/** Every TypeScript source under `directory`, recursively — a nested module such as `workflow/checks/` is scanned too. */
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
 * One source parsed by the TypeScript AST pass. `sourceFile` is the compiler's node tree; the helpers below read only
 * syntax, never types, because the guard runs on type-stripped sources and must not open a full program.
 */
type AstSource = {
	readonly rel: string;
	readonly sourceFile: any;
};

let parser: API | undefined;

/** The one parser process the suite starts; closed after the last test so `node --test` exits cleanly. */
function parserApi(): API {
	parser ??= new API();
	return parser;
}

after(() => {
	parser?.close();
});

/**
 * Parse every source in one snapshot and run `body` over the results. The sources are written to a throw-away
 * directory because the compiler API parses files, not strings; the directory and snapshot are released before the
 * caller sees the result, so no AST node outlives its snapshot.
 */
function withAst<T>(sources: readonly Source[], body: (parsed: readonly AstSource[]) => T): T {
	const api = parserApi();
	const directory = mkdtempSync(join(tmpdir(), "espec-guard-ast-"));
	try {
		const files = sources.map((source) => {
			const path = join(directory, source.rel);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, source.text);
			return { rel: source.rel, path };
		});
		const snapshot = api.updateSnapshot({ openFiles: files.map((file) => file.path) });
		try {
			const parsed = files.map((file) => {
				const project = snapshot.getDefaultProjectForFile(file.path);
				const sourceFile = project?.program.getSourceFile(file.path);
				assert.ok(sourceFile !== undefined, `the AST pass parsed src/${file.rel}`);
				return { rel: file.rel, sourceFile };
			});
			return body(parsed);
		} finally {
			// Release the `openFiles` registrations too: a snapshot disposal does not close them, and the shared client
			// would otherwise accumulate one registration per guard snapshot.
			snapshot.dispose();
			api.updateSnapshot({ closeFiles: files.map((file) => file.path) }).dispose();
		}
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

/** The module specifiers visible in one parsed source, including re-exports and literal dynamic imports. */
function astImports(sourceFile: any): string[] {
	const found: string[] = [];
	const stringValue = (node: any): string | undefined => (ast.isStringLiteral(node) ? node.text : undefined);
	const visit = (node: any): void => {
		if (ast.isImportDeclaration(node)) {
			const specifier = stringValue(node.moduleSpecifier);
			if (specifier !== undefined) found.push(specifier);
		} else if (ast.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
			const specifier = stringValue(node.moduleSpecifier);
			if (specifier !== undefined) found.push(specifier);
		} else if (ast.isImportEqualsDeclaration(node) && ast.isExternalModuleReference(node.moduleReference)) {
			const specifier = stringValue(node.moduleReference.expression);
			if (specifier !== undefined) found.push(specifier);
		} else if (ast.isCallExpression(node)) {
			if (node.expression.kind === ast.SyntaxKind.ImportKeyword) {
				const specifier = stringValue(node.arguments[0]);
				if (specifier !== undefined) found.push(specifier);
			} else if (ast.isIdentifier(node.expression) && node.expression.text === "require") {
				const specifier = stringValue(node.arguments[0]);
				if (specifier !== undefined) found.push(specifier);
			} else if (ast.isIdentifier(node.expression) && node.expression.text === "createRequire") {
				found.push("createRequire:<dynamic>");
			}
		}
		node.forEachChild(visit);
	};
	visit(sourceFile);
	return found;
}

/** The zone a `src/`-relative path belongs to. */
function zoneOf(rel: string): string {
	return rel.split("/")[0] ?? "";
}

/** The lower-zone barrels each zone may import; a same-zone `./` import is always legal. */
const ZONE_BARRELS: Readonly<Record<string, ReadonlySet<string>>> = {
	composition: new Set(["state/index.ts", "workflow/index.ts", "context/index.ts", "ui/index.ts"]),
	workflow: new Set(["state/index.ts", "context/index.ts"]),
	context: new Set(["state/index.ts"]),
	state: new Set(),
	ui: new Set(["state/index.ts", "composition/index.ts"]),
};

/**
 * Whether one bare specifier is inside a zone's allowlist. Composition is the top of the graph: the engine at any
 * subpath (storage and its `env` types included), pi-schema, Node builtins, and the session lock. Workflow and
 * vocabulary speak pi-durable's root and pi-schema; agent shape adds pi-durable's `/tools`; a projection names no
 * engine and imports no bare package at all.
 */
function isAllowedBareImport(zone: string, specifier: string): boolean {
	if (zone === "composition") {
		return (
			/^@earendil-works\/pi-durable(?:\/.*)?$/.test(specifier) ||
			specifier === "@earendil-works/pi-schema" ||
			specifier.startsWith("node:") ||
			specifier === "proper-lockfile"
		);
	}
	if (zone === "state" || zone === "workflow") {
		return specifier === "@earendil-works/pi-durable" || specifier === "@earendil-works/pi-schema";
	}
	if (zone === "context") {
		return (
			specifier === "@earendil-works/pi-durable" ||
			specifier === "@earendil-works/pi-durable/tools" ||
			specifier === "@earendil-works/pi-schema"
		);
	}
	return false;
}

/** Whether a `src/`-relative directory is a module with an `index.ts` barrel. */
function hasBarrel(directory: string): boolean {
	return existsSync(join(SRC, directory, "index.ts"));
}

/**
 * Rule 10's AST import pass: every relative import stays in its zone and enters another module through its `index.ts`
 * barrel; every bare import is in the zone's allowlist; `createRequire` is never allowed. A module is any directory
 * with an `index.ts`, so the rule generalizes beyond a literal `checks/`. A relative specifier built at run time is
 * invisible to this pass, and review owns that hole.
 */
function rule10ImportViolations(sources: readonly Source[]): string[] {
	return withAst(sources, (parsed) =>
		parsed.flatMap(({ rel, sourceFile }): string[] => {
			const zone = zoneOf(rel);
			const violations: string[] = [];
			for (const specifier of astImports(sourceFile)) {
				if (specifier === "createRequire:<dynamic>") {
					violations.push(`${rel} uses createRequire; no zone may load a dynamic module`);
					continue;
				}
				if (!specifier.startsWith(".")) {
					if (!isAllowedBareImport(zone, specifier)) violations.push(`${rel} imports ${JSON.stringify(specifier)}`);
					continue;
				}
				const target = posix.normalize(posix.join(posix.dirname(rel), specifier));
				if (zoneOf(target) !== zone) {
					if (ZONE_BARRELS[zone]?.has(target) === true) continue;
					violations.push(`${rel} imports ${JSON.stringify(specifier)}, which leaves the ${zone} zone without a barrel`);
					continue;
				}
				// Same zone: another module is private behind its barrel, while a sibling file stays legal.
				const targetDirectory = posix.dirname(target);
				const barrel = posix.join(targetDirectory, "index.ts");
				if (
					target !== barrel &&
					targetDirectory !== posix.dirname(rel) &&
					hasBarrel(targetDirectory)
				) {
					violations.push(`${rel} imports ${JSON.stringify(specifier)}, bypassing the ${targetDirectory}/index.ts barrel`);
				}
			}
			return violations;
		}),
	);
}

/** One doc family's sanctioned materializers (`tx.doc`) and field writers (assignments). */
type DocFamilyRule = {
	readonly txDoc: readonly string[];
	readonly assign: readonly string[];
};

/**
 * AGENTS.md rule 2 mapped onto the tree. `PlanDoc` has two sanctioned `tx.doc` sites: the admission verbs write it and
 * `workflow/job.ts` reads it inside the commit that freezes `approvedPlan`; only the controller assigns its fields.
 * `JobDoc`, `ProofDoc`, and `SandboxDoc` are written by their in-zone task files only.
 */
const DOC_FAMILY_RULES: Readonly<Record<string, DocFamilyRule>> = {
	PlanDoc: {
		txDoc: ["composition/controller.ts", "workflow/job.ts"],
		assign: ["composition/controller.ts"],
	},
	JobDoc: {
		txDoc: ["workflow/job.ts", "workflow/phase-runs.ts", "workflow/needs-human.ts"],
		assign: ["workflow/job.ts", "workflow/phase-runs.ts", "workflow/needs-human.ts"],
	},
	ProofDoc: {
		txDoc: ["workflow/prove.ts"],
		assign: ["workflow/prove.ts"],
	},
	SandboxDoc: {
		txDoc: ["workflow/red.ts", "workflow/green.ts", "workflow/prove.ts"],
		assign: ["workflow/red.ts", "workflow/green.ts", "workflow/prove.ts"],
	},
};

/**
 * The variable names a family value is bound to in the tree. The AST pass seeds these, then follows `const alias =
 * value` and `const doc = tx.doc(Family, …)` declarations, so an alias inherits the family and a write through it is
 * caught. A receiver bound through a call (`pick().park = …`) is still invisible; review owns that.
 */
const DOC_RECEIVERS: Readonly<Record<string, readonly string[]>> = {
	job: ["JobDoc"],
	run: ["JobDoc"],
	proof: ["ProofDoc"],
	sandbox: ["SandboxDoc"],
	plan: ["PlanDoc"],
};

/** Peel the expression wrappers a document value travels through before an assignment or alias. */
function unwrapExpression(node: any): any {
	let current = node;
	while (
		current !== undefined &&
		(ast.isParenthesizedExpression(current) ||
			ast.isAsExpression(current) ||
			ast.isSatisfiesExpression(current) ||
			ast.isAwaitExpression(current) ||
			ast.isNonNullExpression(current))
	) {
		current = current.expression;
	}
	return current;
}

/** The identifier at the root of a property or element access (`job.runs` → `job`). */
function baseIdentifier(node: any): string | undefined {
	let current = unwrapExpression(node);
	while (
		current !== undefined &&
		(ast.isPropertyAccessExpression(current) || ast.isElementAccessExpression(current))
	) {
		current = unwrapExpression(current.expression);
	}
	return current !== undefined && ast.isIdentifier(current) ? current.text : undefined;
}

/** In-place methods that mutate a document field, so a call through a family receiver is a write. `set` is included
 * defensively for a Map-shaped field. */
const MUTATING_METHODS = new Set([
	"push",
	"pop",
	"shift",
	"unshift",
	"splice",
	"sort",
	"reverse",
	"fill",
	"copyWithin",
	"set",
]);

/**
 * Rule 2's AST sole-writer pass. A `tx.doc(Family, …)` call (including through a local alias of `tx`) must come from
 * a sanctioned materializer; a write to a value known to be a family (including through local aliases) must come from
 * a sanctioned writer. A write is a field assignment, a mutating method call (`job.runs.push(…)`), `Object.assign`
 * with the family as its target, or `delete job.field`. Reads through `snapshot`/`observeDoc` stay legal.
 *
 * Receivers are seeded exactly as before — a family alias from an identifier initializer or a `tx.doc(Family, …)`
 * declaration — so `lines.push(…)` is not a document write. A receiver bound through a parameter or a call
 * (`pick().runs.push(…)`), or found by destructuring, is invisible to this pass; review owns those.
 */
function rule2WriteViolations(sources: readonly Source[]): string[] {
	return withAst(sources, (parsed) =>
		parsed.flatMap(({ rel, sourceFile }): string[] => {
			const violations: string[] = [];
			const families = new Map<string, Set<string>>();
			for (const [name, seeds] of Object.entries(DOC_RECEIVERS)) families.set(name, new Set(seeds));
			const txAliases = new Set<string>(["tx"]);

			const add = (name: string, family: string): void => {
				const known = families.get(name) ?? new Set<string>();
				known.add(family);
				families.set(name, known);
			};
			const familiesOf = (name: string | undefined): Set<string> =>
				name === undefined ? new Set<string>() : (families.get(name) ?? new Set<string>());

			const propertyName = (node: any): string | undefined => {
				const target = unwrapExpression(node);
				if (target === undefined) return undefined;
				if (ast.isIdentifier(target)) return target.text;
				if (ast.isPropertyAccessExpression(target)) {
					return ast.isIdentifier(target.name) ? target.name.text : target.name.getText(sourceFile);
				}
				return undefined;
			};

			const noteWrite = (family: string, property: string | undefined, base: string | undefined, how?: string): void => {
				if (DOC_FAMILY_RULES[family]?.assign.includes(rel) === true) return;
				const target = property === undefined ? family : `${family}.${property}`;
				const method = how === undefined ? "" : ` via ${how}`;
				violations.push(
					`${rel} writes ${target}${method} through \`${base}\`; only ${DOC_FAMILY_RULES[family]?.assign.join(", ")} may write it`,
				);
			};

			const docCallFamily = (node: any): string | undefined => {
				const call = unwrapExpression(node);
				if (call === undefined || !ast.isCallExpression(call)) return undefined;
				const callee = unwrapExpression(call.expression);
				if (!ast.isPropertyAccessExpression(callee)) return undefined;
				const method = ast.isIdentifier(callee.name) ? callee.name.text : callee.name.getText(sourceFile);
				if (method !== "doc") return undefined;
				const receiver = baseIdentifier(callee.expression);
				if (receiver === undefined || !txAliases.has(receiver)) return undefined;
				const argument = unwrapExpression(call.arguments[0]);
				if (argument === undefined || !ast.isIdentifier(argument)) return undefined;
				return argument.text in DOC_FAMILY_RULES ? argument.text : undefined;
			};

			const visit = (node: any): void => {
				if (ast.isVariableDeclaration(node) && ast.isIdentifier(node.name) && node.initializer !== undefined) {
					const name = node.name.text;
					const initializer = unwrapExpression(node.initializer);
					if (initializer !== undefined && ast.isIdentifier(initializer)) {
						if (initializer.text === "tx") txAliases.add(name);
						for (const family of familiesOf(initializer.text)) add(name, family);
					}
					const family = docCallFamily(initializer);
					if (family !== undefined) add(name, family);
				}

				if (ast.isBinaryExpression(node) && ast.isAssignmentOperatorToken(node.operatorToken)) {
					const left = unwrapExpression(node.left);
					if (ast.isPropertyAccessExpression(left)) {
						const base = baseIdentifier(left.expression);
						const property = ast.isIdentifier(left.name) ? left.name.text : left.name.getText(sourceFile);
						for (const family of familiesOf(base)) noteWrite(family, property, base);
					}
				}

				if (ast.isCallExpression(node)) {
					const callee = unwrapExpression(node.expression);
					if (callee !== undefined && ast.isPropertyAccessExpression(callee)) {
						const method = ast.isIdentifier(callee.name) ? callee.name.text : callee.name.getText(sourceFile);
						if (method === "assign" && baseIdentifier(callee.expression) === "Object") {
							const target = baseIdentifier(node.arguments[0]);
							for (const family of familiesOf(target)) noteWrite(family, undefined, target, "Object.assign");
						} else if (MUTATING_METHODS.has(method)) {
							const base = baseIdentifier(callee.expression);
							for (const family of familiesOf(base)) noteWrite(family, propertyName(callee.expression), base, method);
						}
					}
				}

				if (ast.isDeleteExpression(node)) {
					const target = unwrapExpression(node.expression);
					if (target !== undefined && ast.isPropertyAccessExpression(target)) {
						const base = baseIdentifier(target.expression);
						for (const family of familiesOf(base)) noteWrite(family, propertyName(target), base, "delete");
					}
				}

				const family = docCallFamily(node);
				if (family !== undefined && !DOC_FAMILY_RULES[family]?.txDoc.includes(rel)) {
					violations.push(`${rel} materializes ${family} with tx.doc(); only ${DOC_FAMILY_RULES[family]?.txDoc.join(", ")} may`);
				}

				node.forEachChild(visit);
			};

			visit(sourceFile);
			return violations;
		}),
	);
}

/** The doc families `src/state/` exports, discovered from their definitions so a new family cannot skip rule 2. */
function docFamilies(sources: readonly Source[]): string[] {
	const found: string[] = [];
	for (const source of sources.filter((candidate) => candidate.rel.startsWith("state/"))) {
		for (const match of codeOf(source.text).matchAll(/export const (\w+Doc)\s*=\s*defineDoc(?:Family)?\s*[<(]/g)) {
			if (match[1] !== undefined) found.push(match[1]);
		}
	}
	return found.sort();
}

/**
 * A task definition's migration contract. Every definition declares a version and a `migrate`; a version above 1 is a
 * promise to parked jobs, so its `migrate` may not still be the bare cast version-1 stubs use as an honest placeholder.
 * The bare-cast matcher is deliberately narrow; it prevents the known lie, not a wrong conversion.
 */
const BARE_CAST_MIGRATE =
	/^migrate: \(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>\s*\(\{\s*\1\s*:\s*\1\s+as\s+(?:unknown\s+as\s+)?[^,]+?,\s*\2\s*:\s*\2\s+as\s+[^,]+?,?\s*\}\)/;

/**
 * Rule 3 (tasks): `defineTask` only in `workflow/`, every name `espec.`-prefixed, every bump a real migration. This is a
 * text proxy: a definition built under another identifier or a name assembled at run time is invisible, and review owns
 * it.
 */
function rule3TaskViolations(sources: readonly Source[]): string[] {
	const violations: string[] = [];
	for (const source of sources) {
		const code = codeOf(source.text);
		if (!/\bdefineTask\b/.test(code)) continue;
		if (!source.rel.startsWith("workflow/")) violations.push(`${source.rel} defines a task outside workflow/`);

		const names = [...code.matchAll(/\bname:\s*"([^"]+)"/g)].map((match) => match[1] ?? "");
		if (names.length === 0) violations.push(`${source.rel} defines a task without a name`);
		for (const name of names) {
			if (!name.startsWith("espec.")) violations.push(`${source.rel} names ${JSON.stringify(name)} without the espec. prefix`);
		}

		const version = /\bversion:\s*(\d+)/.exec(code);
		if (version === null) {
			violations.push(`${source.rel} declares no \`version\``);
			continue;
		}
		if (!/\bmigrate\s*[:(]/.test(code)) {
			violations.push(`${source.rel} declares no \`migrate\``);
			continue;
		}
		if (Number(version[1]) > 1) {
			const migrate = code.slice(code.indexOf("migrate")).replace(/\s+/g, " ").trim();
			if (BARE_CAST_MIGRATE.test(migrate)) {
				violations.push(`${source.rel} declares version ${version[1]} with a bare-cast migrate`);
			}
		}
	}
	return violations;
}

/**
 * A sleep deadline the guard refuses: an `until` property on a committed sleeping state, or a direct `sleepUntil(`
 * call. Deliberately narrow — a computed property key (`{ ["until"]: t }`), a deadline assembled in a variable, or an
 * alias to `sleepUntil` is invisible to it, so review owns those.
 */
const UNTIL = /\buntil\s*:|\bsleepUntil\s*\(/;

/** Rule 9: the only files whose sleeping states may carry `signals` are the parks and the phase answer sleeps. */
const PHASE_SIGNAL_SLEEPS = ["workflow/green.ts", "workflow/red.ts"] as const;
const SIGNAL_SLEEP_FILES = new Set<string>(["workflow/needs-human.ts", ...PHASE_SIGNAL_SLEEPS]);

/** Rule 9: a workflow sleeping state carrying `signals` must be one the park helpers or a phase answer owns. A sleep
 * assembled through a spread or a variable is invisible to this token scan; review owns it. */
function rule9SignalSleepViolations(sources: readonly Source[]): string[] {
	return sources
		.filter(
			(source) =>
				source.rel.startsWith("workflow/") &&
				/\bsignals\s*:/.test(codeOf(source.text)) &&
				!SIGNAL_SLEEP_FILES.has(source.rel),
		)
		.map((source) => source.rel);
}

/** Rule 9: a phase's answer sleep is on the built-in `SubmissionSettled`, never a gate or park token. */
function rule9PhaseAnswerViolations(sources: readonly Source[]): string[] {
	const violations: string[] = [];
	for (const rel of PHASE_SIGNAL_SLEEPS) {
		const phase = sources.find((source) => source.rel === rel);
		if (phase === undefined) continue;
		const tokens = [...codeOf(phase.text).matchAll(/\b([A-Z][A-Za-z]+)\.key\s*\(/g)].map((match) => match[1] ?? "");
		const unique = [...new Set(tokens)];
		if (unique.length !== 1 || unique[0] !== "SubmissionSettled") {
			violations.push(`${rel} sleeps on ${unique.join(", ")} instead of SubmissionSettled`);
		}
	}
	return violations;
}

/** Rule 9: no sleeping state carries `until` and nothing calls `sleepUntil(`. */
function rule9DeadlineViolations(sources: readonly Source[]): string[] {
	return sources.filter((source) => UNTIL.test(codeOf(source.text))).map((source) => source.rel);
}

/**
 * A command execution the guard refuses outside the three sanctioned sites: a `child_process` import, or one of node's
 * exec/spawn entry points. Deliberately narrow — it catches the spellings a real executor uses, and review owns the
 * rest. `context/run-tests.ts` matches through `env.exec(`, `composition/backend-git.ts` through its git runner.
 */
const EXECUTION = /child_process|\bexecSync\b|\bexecFileSync\b|\bexecFile\b|\b(?:exec|spawn|fork)\s*\(/;

/** The two self-verification executors outside `workflow/checks/` that AGENTS.md sanctions (rule 3/4). */
const EXECUTION_EXCEPTIONS = new Set(["context/run-tests.ts", "composition/backend-git.ts"]);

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

/** Rule 3 (verification): external verification commands only under `workflow/checks/` plus the two exceptions. */
function rule3ExecutionViolations(sources: readonly Source[]): string[] {
	return executionOffenders(sources);
}

/** The files allowed to mention the `PlanDoc` family: its definition, writers, sanctioned readers, and projections. */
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

/** The files allowed to mention the `JobDoc` family: its definition, re-export, writers, and sanctioned readers. */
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

/** The files allowed to mention the `ProofDoc` family: its definition, re-export, writer, and the supervisor's names. */
const PROOF_DOC_FILES = new Set([
	"state/proof.ts",
	"state/index.ts",
	"workflow/prove.ts",
	"workflow/job.ts",
	// The join helper names the family kind when it records PROVE's evidence on the job, exactly as the supervisor does.
	"workflow/phase-runs.ts",
	// The dashboard source reads the proof verdict through `observeDoc` when the job has joined no receipt yet (Phase 8).
	"composition/dashboard-source.ts",
]);

/**
 * The files allowed to mention the `ReconciliationEvent` entry: its definition and re-export, its sole writer, and the
 * dashboard source, which reads the newest verdict recorded for a plan — a read, never an append.
 */
const RECONCILIATION_EVENT_FILES = new Set([
	"state/entries.ts",
	"state/index.ts",
	"composition/reconcile.ts",
	"composition/dashboard-source.ts",
]);

/**
 * A durable entry write the dashboard source must never carry: an entry append, or a commit that could carry one.
 * Deliberately narrow — an append reached through a locally aliased `tx`, a family token held in a variable, or a
 * helper that writes on the caller's behalf is invisible to this scan, so review owns those. The source reads the
 * entry kind through `ReconciliationEvent.is(...)`, which this pattern does not match.
 */
const ENTRY_WRITE = /\.appendEntry\s*\(|\.commit\s*\(|\btx\.(?:set|appendEntry|signal|createTask)\s*\(/;

/** The admission boundary's engine entry points: storage, the session lock, and opening a Harness. */
const ENGINE_ADMISSION = /\bopenNodeSqliteStorage\b|pi-durable\/storage|\bproper-lockfile\b|\bHarness\s*\.\s*open\s*\(/;

/** Rule 1 (signals): the controller's verbs are the only external signal senders. */
const SIGNAL_DELIVERY = /\btx\.signal\s*\(|\bharness\.signal\s*\(/;

/** Task creation sites, for rule 11's "the anchor is the only background creation" half. */
const TASK_CREATION = /\btx\.createTask\s*\(|\bharness\.createTask\s*\(/;

/** Rule 3: a literal `git` launch; the host backend is the only file allowed to carry one. */
const GIT_LAUNCH = /\b(?:execFileSync|execSync|execFile|exec|spawnSync|spawn|fork)\s*\(\s*["']git["']/;

/** Rule 3: the one hasher. */
const HASHING = /\bcreateHash\b|\bsha256\b/;
const DIGEST_FILE = "composition/plan-digest.ts";

/** The files that may admit a plan: the controller's `commitPlan` is the one sanctioned `createTask` at admission. */
const ADMISSION_FILE = "composition/controller.ts";

/** Rule 1 (admission): storage, the session lock, and `Harness.open` live only in `composition/`. A call reached
 * through an alias or a dynamically built storage specifier is invisible to this token scan; review owns it. */
function rule1AdmissionViolations(sources: readonly Source[]): string[] {
	return sources
		.filter((source) => ENGINE_ADMISSION.test(codeOf(source.text)) && !source.rel.startsWith("composition/"))
		.map((source) => source.rel);
}

/** Rule 1 (signals): only `composition/controller.ts` delivers a hand signal. An alias to `tx.signal` or a delivery
 * hidden behind a helper is invisible to this token scan; review owns it. */
function rule1SignalViolations(sources: readonly Source[]): string[] {
	return sources
		.filter((source) => source.rel !== ADMISSION_FILE && SIGNAL_DELIVERY.test(codeOf(source.text)))
		.map((source) => source.rel);
}

/** The `espec.check.*` task tokens defined inside the `workflow/checks/` module. */
function checkTaskTokens(sources: readonly Source[]): string[] {
	const found: string[] = [];
	for (const source of sources.filter((candidate) => candidate.rel.startsWith("workflow/checks/"))) {
		for (const match of codeOf(source.text).matchAll(/export const (\w+Task)\s*=\s*defineTask\s*[<(]/g)) {
			if (match[1] !== undefined) found.push(match[1]);
		}
	}
	return [...new Set(found)].sort();
}

/**
 * Rule 5 proxy: every task under `workflow/checks/` is spawned by a phase task as a conversation-owned child and runs
 * the `commandCheck` sandwich, so its result is journaled on the check task before the phase joins it. Deliberately
 * narrow: a token held in a variable, a spawn reached through a helper, or a check whose ownership is computed is
 * invisible to this text scan, and it does not prove the phase waits before it reads. Review owns those.
 */
function rule5CheckSpawnViolations(sources: readonly Source[]): string[] {
	const violations: string[] = [];
	for (const token of checkTaskTokens(sources)) {
		const definer = sources.find((source) => new RegExp(`\\bexport const ${token}\\b`).test(codeOf(source.text)));
		if (definer !== undefined && !/\bcommandCheck\s*\(/.test(codeOf(definer.text))) {
			violations.push(`${definer.rel} defines ${token} without commandCheck(); its outcome would not be journaled`);
		}
		const spawners = sources.filter((source) =>
			new RegExp(`\\btx\\.createTask\\s*\\(\\s*${token}\\b`).test(codeOf(source.text)),
		);
		if (spawners.length === 0) {
			violations.push(`${token} is defined but no phase task spawns it as a child`);
			continue;
		}
		for (const spawner of spawners) {
			const code = codeOf(spawner.text);
			if (!spawner.rel.startsWith("workflow/") || spawner.rel.startsWith("workflow/checks/")) {
				violations.push(`${spawner.rel} spawns ${token}; only a phase task in workflow/ may`);
			}
			const owned = new RegExp(
				`tx\\.createTask\\s*\\(\\s*${token}\\b[\\s\\S]*?ownership:\\s*\\{\\s*kind:\\s*"conversation"\\s*\\}`,
			).test(code);
			if (!owned) violations.push(`${spawner.rel} creates ${token} without conversation ownership`);
		}
	}
	return violations;
}

/** The phase tasks whose context must come from committed documents, never from an inherited transcript. */
const PHASE_CONTEXT_FILES = ["workflow/red.ts", "workflow/green.ts", "workflow/prove.ts"] as const;

/**
 * Rule 6 proxy: each phase task configures its own task-owned conversation through the sections seam (and a role pack
 * where one exists), and never reads the carrier transcript or names a parent conversation. Deliberately narrow: a
 * context assembled through a helper or a history token held in a variable is invisible, and review owns the prose.
 */
function rule6PhaseContextViolations(sources: readonly Source[]): string[] {
	const phases = sources.filter((source) => (PHASE_CONTEXT_FILES as readonly string[]).includes(source.rel));
	if (phases.length === 0) return ["no phase task source was scanned"];
	const violations: string[] = [];
	for (const source of phases) {
		const code = codeOf(source.text);
		if (!/\bcreateEspecContext\s*\(/.test(code)) {
			violations.push(`${source.rel} does not configure the plan sections`);
		}
		if (!/\bconfigure\s*\(\s*tx\s*,/.test(code)) {
			violations.push(`${source.rel} does not configure its own phase conversation`);
		}
		if (
			!/tx\.createConversation\s*\(\s*\{\s*ownership:\s*\{\s*kind:\s*"task"\s*,\s*taskId:\s*runtime\.taskId\s*\}\s*,?\s*\}\s*\)/.test(
				code,
			)
		) {
			violations.push(`${source.rel} does not create its own task-owned conversation`);
		}
		if (/\bruntime\.entry\s*\(|\btask\.conversationId\b|\bparentConversation(?:Id)?\b/.test(code)) {
			violations.push(`${source.rel} names inherited conversation history instead of committed documents`);
		}
	}
	return violations;
}

/**
 * Rule 3: git's probes live only in the job backend; `composition/reconcile.ts` reads through `backend.verify` and is
 * the sole `ReconciliationEvent` writer; the dashboard source may read the entry but never write one. A receiver bound
 * through a helper or a dynamically built command is invisible to this text proxy, and review owns those.
 */
function rule3GitViolations(sources: readonly Source[]): string[] {
	const violations: string[] = [];
	const reconcile = sources.find((source) => source.rel === "composition/reconcile.ts");
	if (reconcile !== undefined) {
		const code = codeOf(reconcile.text);
		if (EXECUTION.test(code)) violations.push("composition/reconcile.ts runs an external command");
		if (!/\.verify\s*\(/.test(code)) violations.push("composition/reconcile.ts does not probe through backend.verify()");
		for (const specifier of importSpecifiers(reconcile.text)) {
			if (specifier !== "@earendil-works/pi-durable" && specifier !== "../state/index.ts") {
				violations.push(`composition/reconcile.ts imports ${JSON.stringify(specifier)}`);
			}
		}
	}
	for (const source of sources) {
		if (GIT_LAUNCH.test(codeOf(source.text)) && source.rel !== "composition/backend-git.ts") {
			violations.push(`${source.rel} launches git; only composition/backend-git.ts may`);
		}
		if (
			/\bReconciliationEvent\b/.test(codeOf(source.text)) &&
			!RECONCILIATION_EVENT_FILES.has(source.rel)
		) {
			violations.push(`${source.rel} names ReconciliationEvent; only its state definition, composition/reconcile.ts, and the dashboard source may`);
		}
	}
	const dashboard = sources.find((source) => source.rel === "composition/dashboard-source.ts");
	if (dashboard !== undefined && ENTRY_WRITE.test(codeOf(dashboard.text))) {
		violations.push("composition/dashboard-source.ts writes a durable entry");
	}
	return violations;
}

/** Rule 3: sha-256 is computed only in the one digest module. Another hash spelling or an alias to `createHash` is
 * invisible to this token scan; review owns it. */
function rule3DigestViolations(sources: readonly Source[]): string[] {
	return sources.filter((source) => HASHING.test(codeOf(source.text)) && source.rel !== DIGEST_FILE).map((source) => source.rel);
}

/** Rule 8's proxy: AGENTS.md rule 8 says writes happen only inside commits; the `??=` partial-document write is the
 * shape that silently escapes one. The token scan is deliberately crude and stronger than the document-writing set the
 * rule needs, so there is no alias hole to document. */
function rule8Violations(sources: readonly Source[]): string[] {
	return sources.filter((source) => codeOf(source.text).includes("??=")).map((source) => source.rel);
}

/** Whether an object literal carries an inline `background: true` property. */
function hasBackgroundTrue(options: any): boolean {
	for (const property of options.properties) {
		if (!ast.isPropertyAssignment(property)) continue;
		const name = ast.isIdentifier(property.name)
			? property.name.text
			: ast.isStringLiteral(property.name)
				? property.name.text
				: undefined;
		if (name !== "background") continue;
		const initializer = unwrapExpression(property.initializer);
		return initializer !== undefined && initializer.kind === ast.SyntaxKind.TrueKeyword;
	}
	return false;
}

/** Rule 11: every `background: true` anchor outside the controller's admission is a violation. A flag assembled in a
 * variable is invisible to this token scan; the AST pass below binds the controller's one creation to it. */
function rule11Violations(sources: readonly Source[]): string[] {
	return sources
		.filter((source) => /background\s*:\s*true/.test(codeOf(source.text)) && source.rel !== ADMISSION_FILE)
		.map((source) => source.rel);
}

/**
 * Rule 11's AST anchor binding: the controller's one `tx.createTask` names the `JobTask` token and carries an inline
 * `background: true` option. A detached options variable is a violation; a value built through a helper is invisible
 * to this pass, and review owns it.
 */
function rule11AnchorViolations(sources: readonly Source[]): string[] {
	const controller = sources.filter((source) => source.rel === ADMISSION_FILE);
	if (controller.length === 0) return [`${ADMISSION_FILE} is missing`];
	return withAst(controller, (parsed) =>
		parsed.flatMap(({ rel, sourceFile }): string[] => {
			const violations: string[] = [];
			let creations = 0;
			const nameOf = (node: any): string | undefined => {
				const value = unwrapExpression(node);
				if (value === undefined) return undefined;
				if (ast.isIdentifier(value)) return value.text;
				if (ast.isPropertyAccessExpression(value)) {
					return ast.isIdentifier(value.name) ? value.name.text : value.name.getText(sourceFile);
				}
				return undefined;
			};
			const visit = (node: any): void => {
				if (ast.isCallExpression(node) && ast.isPropertyAccessExpression(node.expression)) {
					const callee = node.expression;
					const method = ast.isIdentifier(callee.name) ? callee.name.text : callee.name.getText(sourceFile);
					if (method === "createTask" && baseIdentifier(callee.expression) === "tx") {
						creations += 1;
						const token = nameOf(node.arguments[0]);
						if (token !== "JobTask") {
							violations.push(
								`${rel} creates ${token === undefined ? "an unnamed task" : JSON.stringify(token)} instead of the JobTask admission anchor`,
							);
						}
						const options = unwrapExpression(node.arguments[2]);
						if (options === undefined || !ast.isObjectLiteralExpression(options)) {
							violations.push(
								`${rel} creates the job with options that are not an inline object literal; the \`background: true\` anchor must be in the createTask call`,
							);
						} else if (!hasBackgroundTrue(options)) {
							violations.push(`${rel} creates the job without \`background: true\`; the admission anchor is the one background task`);
						}
					}
				}
				node.forEachChild(visit);
			};
			visit(sourceFile);
			if (creations === 0) violations.push(`${rel} creates no task at admission; the JobTask anchor is missing`);
			if (creations > 1) violations.push(`${rel} creates ${creations} tasks at admission; only the JobTask anchor may be created`);
			return violations;
		}),
	);
}

/** The line count a file's text represents, not counting the empty element after a trailing newline. */
function lineCount(text: string): number {
	const lines = text.split(/\r?\n/);
	if (lines.at(-1) === "") lines.pop();
	return lines.length;
}

/** Rule 10's file-shape proxy: no `src/` file exceeds 500 lines. */
function lineCeilingViolations(sources: readonly Source[]): string[] {
	return sources.filter((source) => lineCount(source.text) > 500).map((source) => `${source.rel} (${lineCount(source.text)} lines)`);
}

/**
 * The prose of a source's leading comment: the leading `//` run or the first block comment, stripped of its markers.
 * Returns `undefined` when the file does not open with a comment at all.
 */
function topCommentProse(text: string): string[] | undefined {
	const lines = text.split(/\r?\n/);
	const first = lines.findIndex((line) => line.trim() !== "");
	const opening = lines[first]?.trim() ?? "";
	if (!opening.startsWith("/*") && !opening.startsWith("//")) return undefined;

	let block: string[];
	if (opening.startsWith("//")) {
		const rest = lines.slice(first);
		const end = rest.findIndex((line) => !line.trim().startsWith("//"));
		block = end === -1 ? rest : rest.slice(0, end);
	} else {
		const tail = lines.slice(first).join("\n");
		const end = tail.indexOf("*/");
		block = (end === -1 ? tail : tail.slice(0, end)).split(/\r?\n/);
	}

	return block
		.map((line) => line.replace(/^[\s/*!]+/, "").trim())
		.filter((line) => line !== "");
}

/** Rule 10's file-shape proxy: every file opens with a ≥2-line intent comment naming its dependents. A terse comment
 * can still pass; review owns whether the prose is faithful. */
function intentCommentViolations(sources: readonly Source[]): string[] {
	const violations: string[] = [];
	for (const source of sources) {
		const prose = topCommentProse(source.text);
		if (prose === undefined) {
			violations.push(`${source.rel} does not open with a top-level comment`);
			continue;
		}
		if (prose.length < 2) {
			violations.push(`${source.rel} has a one-line top comment`);
			continue;
		}
		if (!/\b(?:Depends on|Consumers?|depends on|consumers?)\b/.test(prose.join(" "))) {
			violations.push(`${source.rel} does not name its dependents in the top comment`);
		}
	}
	return violations;
}

/**
 * Rule 10's one-heading-per-file proxy: a markdown-style heading inside a comment line may appear at most once.
 * `#` through `######` all count. It reads headings, not prose, so a second intent told in paragraphs is review's job.
 */
function headingViolations(sources: readonly Source[]): string[] {
	return sources
		.filter((source) => {
			const headings = source.text
				.split(/\r?\n/)
				.filter((line) => /^\s*(?:\*|\/\/)?\s*#{1,6}\s+\S/.test(line));
			return headings.length > 1;
		})
		.map((source) => source.rel);
}

/** A tool, section, or hook definition. The zone contract puts all three in `context/`. */
const DEFINITION = /\bdefineTool\s*\(|\bsection\s*\(|\bhook\s*\(|\bwrapTool\s*\(/;

/** Build one synthetic source for a matcher's conforming or violating sample. */
function fixture(rel: string, text: string): Source {
	return { path: join(SRC, rel), rel, text };
}

/** One rule matcher's two samples: the tool must accept the first and report the second. */
type Sample = {
	readonly id: RuleId;
	readonly name: string;
	readonly conforming: readonly Source[];
	readonly violating: readonly Source[];
	readonly find: (sources: readonly Source[]) => string[];
	readonly expect?: RegExp;
};

const samples: readonly Sample[] = [
	{
		id: 3,
		name: "a version-2 task with a real conversion",
		conforming: [
			fixture(
				"workflow/red.ts",
				`defineTask({ name: "espec.red", version: 2, migrate: (input, checkpoint) => ({ input: { ...input }, checkpoint }) });`,
			),
		],
		violating: [
			fixture(
				"workflow/red.ts",
				`defineTask({ name: "espec.red", version: 2, migrate: (input, checkpoint) => ({ input: input as RedInput, checkpoint: checkpoint as RedCheckpoint }) });`,
			),
		],
		find: rule3TaskViolations,
		expect: /bare-cast migrate/,
	},
	{
		id: 3,
		name: "a task defined outside workflow",
		conforming: [fixture("workflow/red.ts", `defineTask({ name: "espec.red", version: 1, migrate: (i, c) => ({ i, c }) });`)],
		violating: [fixture("composition/red.ts", `defineTask({ name: "espec.red", version: 1, migrate: (i, c) => ({ i, c }) });`)],
		find: rule3TaskViolations,
		expect: /outside workflow/,
	},
	{
		id: 2,
		name: "a JobDoc write through a local alias in its writer",
		conforming: [
			fixture(
				"workflow/job.ts",
				`function write(job: any, tx: any) { const j = job; j.park = { round: 1 }; const t = tx; t.doc(JobDoc, "p"); }`,
			),
		],
		violating: [
			fixture("composition/dashboard-source.ts", `function mutate(job: any) { const j = job; j.park = { round: 1 }; }`),
		],
		find: rule2WriteViolations,
		expect: /writes JobDoc\.park/,
	},
	{
		id: 2,
		name: "a JobDoc materialization through an alias of tx",
		conforming: [fixture("workflow/job.ts", `function read(tx: any) { const t = tx; t.doc(JobDoc, "p"); }`)],
		violating: [fixture("composition/controller.ts", `function materialize(tx: any) { const t = tx; t.doc(JobDoc, "p"); }`)],
		find: rule2WriteViolations,
		expect: /materializes JobDoc/,
	},
	{
		id: 2,
		name: "an in-place JobDoc array mutation",
		conforming: [
			fixture("workflow/phase-runs.ts", `function record(job: any) { job.runs.push({ phase: "red", attempt: 1 }); }`),
		],
		violating: [
			fixture("composition/dashboard-source.ts", `function mutate(job: any) { job.runs.push({ phase: "red", attempt: 1 }); }`),
		],
		find: rule2WriteViolations,
		expect: /writes JobDoc\.runs via push/,
	},
	{
		id: 2,
		name: "an Object.assign onto a JobDoc",
		conforming: [fixture("workflow/job.ts", `function write(job: any) { Object.assign(job, { phase: "red" }); }`)],
		violating: [
			fixture("composition/dashboard-source.ts", `function mutate(job: any) { Object.assign(job, { phase: "red" }); }`),
		],
		find: rule2WriteViolations,
		expect: /writes JobDoc via Object\.assign/,
	},
	{
		id: 2,
		name: "a delete of a JobDoc field",
		conforming: [fixture("workflow/job.ts", `function write(job: any) { delete job.park; }`)],
		violating: [fixture("composition/dashboard-source.ts", `function mutate(job: any) { delete job.park; }`)],
		find: rule2WriteViolations,
		expect: /writes JobDoc\.park via delete/,
	},
	{
		id: 1,
		name: "Harness.open in the admission zone",
		conforming: [fixture("composition/main.ts", `Harness.open(storage, options);`)],
		violating: [fixture("state/plan.ts", `Harness.open(storage, options);`)],
		find: rule1AdmissionViolations,
		expect: /state\/plan\.ts/,
	},
	{
		id: 1,
		name: "a hand signal from the controller",
		conforming: [fixture("composition/controller.ts", `tx.signal(task, StartRequest, key, payload);`)],
		violating: [fixture("workflow/job.ts", `harness.signal(task, StartRequest, key, payload);`)],
		find: rule1SignalViolations,
		expect: /workflow\/job\.ts/,
	},
	{
		id: 3,
		name: "an external command in an evidence check",
		conforming: [fixture("workflow/checks/command.ts", `spawn(command);`)],
		violating: [fixture("workflow/red.ts", `spawn(command);`)],
		find: rule3ExecutionViolations,
		expect: /workflow\/red\.ts/,
	},
	{
		id: 3,
		name: "reconciliation probing read-only through the backend port",
		conforming: [fixture("composition/reconcile.ts", `async function reconcile(backend: any) { await backend.verify({}); }`)],
		violating: [
			fixture("composition/reconcile.ts", `async function reconcile(backend: any) { await backend.verify({}); }`),
			fixture("workflow/job.ts", `const entry = ReconciliationEvent;`),
		],
		find: rule3GitViolations,
		expect: /workflow\/job\.ts names ReconciliationEvent/,
	},
	{
		id: 3,
		name: "git launched only from the host backend",
		conforming: [fixture("composition/backend-git.ts", `execFile("git", ["status"]);`)],
		violating: [fixture("workflow/red.ts", `execFile("git", ["status"]);`)],
		find: rule3GitViolations,
		expect: /workflow\/red\.ts launches git/,
	},
	{
		id: 3,
		name: "the one digest implementation",
		conforming: [fixture("composition/plan-digest.ts", `const digest = createHash("sha256");`)],
		violating: [fixture("workflow/job.ts", `const digest = createHash("sha256");`)],
		find: rule3DigestViolations,
		expect: /workflow\/job\.ts/,
	},
	{
		id: 5,
		name: "a conversation-owned evidence check spawned by a phase task",
		conforming: [
			fixture("workflow/checks/capture.ts", `export const CaptureTask = defineTask({}); function check() { commandCheck({}); }`),
			fixture(
				"workflow/red.ts",
				`async function spawn(tx: any) { await tx.createTask(CaptureTask, input, { ownership: { kind: "conversation" }, conversationId }); }`,
			),
		],
		violating: [
			fixture("workflow/checks/capture.ts", `export const CaptureTask = defineTask({}); function check() { commandCheck({}); }`),
			fixture(
				"workflow/red.ts",
				`async function spawn(tx: any) { await tx.createTask(CaptureTask, input, { ownership: { kind: "task", taskId } }); }`,
			),
		],
		find: rule5CheckSpawnViolations,
		expect: /without conversation ownership/,
	},
	{
		id: 6,
		name: "a phase task that builds its own conversation from committed sections",
		conforming: [
			fixture(
				"workflow/red.ts",
				`async function brief(tx: any, runtime: any) { const created = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } }); await configure(tx, created.id, { extensions: [createEspecContext(planId), RedRolePack] }); }`,
			),
		],
		violating: [
			fixture(
				"workflow/red.ts",
				`async function brief(tx: any, runtime: any) { await configure(tx, runtime.entry("root").conversationId, { extensions: [createEspecContext(planId)] }); }`,
			),
		],
		find: rule6PhaseContextViolations,
		expect: /task-owned conversation|inherited conversation history/,
	},
	{
		id: 8,
		name: "a whole-field document write",
		conforming: [fixture("workflow/job.ts", `job.park = receipt;`)],
		violating: [fixture("workflow/job.ts", `(job.x ??= {})[k] = v;`)],
		find: rule8Violations,
		expect: /workflow\/job\.ts/,
	},
	{
		id: 9,
		name: "a park helper sleep carrying signals",
		conforming: [fixture("workflow/needs-human.ts", `const sleep = { signals: [StartRequest.key(planId)] };`)],
		violating: [fixture("workflow/job.ts", `const sleep = { signals: [StartRequest.key(planId)] };`)],
		find: rule9SignalSleepViolations,
		expect: /workflow\/job\.ts/,
	},
	{
		id: 9,
		name: "a signals-only sleep with no deadline",
		conforming: [fixture("workflow/needs-human.ts", `sleep({ signals: [StartRequest.key(planId)] });`)],
		violating: [fixture("workflow/needs-human.ts", `sleepUntil(now + 1);`)],
		find: rule9DeadlineViolations,
		expect: /workflow\/needs-human\.ts/,
	},
	{
		id: 10,
		name: "an agent-shape import through the state barrel",
		conforming: [fixture("context/run-tests.ts", `import { JobDoc } from "../state/index.ts";`)],
		violating: [
			fixture(
				"context/run-tests.ts",
				`import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";`,
			),
		],
		find: rule10ImportViolations,
		expect: /run-tests\.ts imports/,
	},
	{
		id: 10,
		name: "a composition import through a lower-zone barrel",
		conforming: [fixture("composition/dashboard-source.ts", `import { PlanDoc } from "../state/index.ts";`)],
		violating: [fixture("composition/dashboard-source.ts", `import { createJobTask } from "../workflow/job.ts";`)],
		find: rule10ImportViolations,
		expect: /without a barrel/,
	},
	{
		id: 10,
		name: "a same-zone import entering a module through its barrel",
		conforming: [fixture("workflow/prove.ts", `import { CommandCheckTask } from "./checks/index.ts";`)],
		violating: [fixture("workflow/prove.ts", `import { CommandCheckTask } from "./checks/command.ts";`)],
		find: rule10ImportViolations,
		expect: /bypassing the workflow\/checks\/index\.ts barrel/,
	},
	{
		id: 10,
		name: "a file under the 500-line ceiling",
		conforming: [fixture("workflow/job.ts", `export const x = 1;`)],
		violating: [fixture("workflow/job.ts", "export const x = 1;\n".repeat(501))],
		find: lineCeilingViolations,
		expect: /501 lines/,
	},
	{
		id: 10,
		name: "a top comment stating intent and dependents",
		conforming: [
			fixture(
				"workflow/job.ts",
				`/**\n * A fixture with one intent.\n * Why: the guard needs a multi-line comment.\n * Depends on: nothing. Consumers: its test.\n */\nexport const x = 1;\n`,
			),
		],
		violating: [fixture("workflow/job.ts", `// one line\nexport const x = 1;\n`)],
		find: intentCommentViolations,
		expect: /one-line top comment/,
	},
	{
		id: 10,
		name: "one heading per file",
		conforming: [fixture("workflow/job.ts", `/**\n * # One\n * Depends on: nothing.\n */\nexport const x = 1;\n`)],
		violating: [fixture("workflow/job.ts", `/**\n * # One\n * # Two\n */\nexport const x = 1;\n`)],
		find: headingViolations,
		expect: /workflow\/job\.ts/,
	},
	{
		id: 11,
		name: "the one background anchor at admission",
		conforming: [fixture("composition/controller.ts", `tx.createTask(JobTask, input, { background: true });`)],
		violating: [fixture("workflow/red.ts", `tx.createTask(RedTask, input, { background: true });`)],
		find: rule11Violations,
		expect: /workflow\/red\.ts/,
	},
	{
		id: 11,
		name: "the admission creation bound to the JobTask and an inline background flag",
		conforming: [fixture("composition/controller.ts", `tx.createTask(JobTask, input, { background: true });`)],
		violating: [fixture("composition/controller.ts", `tx.createTask(JobTask, input, { ownership: { kind: "conversation" } });`)],
		find: rule11AnchorViolations,
		expect: /without `background: true`/,
	},
	{
		id: 11,
		name: "a detached background flag",
		conforming: [fixture("composition/controller.ts", `tx.createTask(JobTask, input, { background: true });`)],
		violating: [
			fixture(
				"composition/controller.ts",
				`const options = { background: true }; tx.createTask(JobTask, input, options);`,
			),
		],
		find: rule11AnchorViolations,
		expect: /not an inline object literal/,
	},
];

test("every rule matcher accepts its conforming sample and reports its violating sample", () => {
	for (const sample of samples) {
		assert.deepEqual(sample.find(sample.conforming), [], `${sample.name}: the conforming sample must pass`);
		const found = sample.find(sample.violating);
		assert.ok(found.length > 0, `${sample.name}: the violating sample must be reported`);
		if (sample.expect !== undefined) {
			assert.match(found.join("\n"), sample.expect, `${sample.name}: the report names the violation`);
		}
	}
});

test("the guard registry names every rule 1–11 as a runnable assertion", () => {
	assert.deepEqual(
		[...registeredRules].sort((left, right) => left - right),
		[...RULES],
		"a deleted rule leaves a hole the registry test must catch",
	);
});

ruleTest(10, "(state) src/state/ imports only pi-durable's root, pi-schema, and its own files", () => {
	const zone = sourcesDeep(STATE, "state/");
	assert.ok(zone.length > 0, "the vocabulary zone should have sources to scan");
	assert.deepEqual(
		rule10ImportViolations(zone),
		[],
		"the state zone may import only @earendil-works/pi-durable, @earendil-works/pi-schema, and ./siblings",
	);
});

ruleTest(10, "(workflow) src/workflow/ imports only pi-durable's root, pi-schema, the state and context barrels, and its own files", () => {
	const zone = sourcesDeep(WORKFLOW, "workflow/");
	assert.ok(zone.length > 0, "the workflow zone should have sources to scan");
	assert.deepEqual(
		rule10ImportViolations(zone),
		[],
		"the workflow zone may import only @earendil-works/pi-durable, @earendil-works/pi-schema, the state and context barrels, and ./siblings",
	);
});

ruleTest(10, "(composition) src/composition/ imports only the engine, pi-schema, node builtins, the lock, and lower-zone barrels", () => {
	const zone = sourcesDeep(COMPOSITION, "composition/");
	assert.ok(zone.length > 0, "the admission zone should have sources to scan");
	assert.deepEqual(
		rule10ImportViolations(zone),
		[],
		"composition may import pi-durable (storage and env included), pi-schema, node:*, proper-lockfile, and state/workflow/context/ui barrels",
	);
});

ruleTest(10, "(context) src/context/ imports only pi-durable (with /tools), pi-schema, the state barrel, and its own files", () => {
	const zone = sourcesDeep(CONTEXT, "context/");
	assert.ok(zone.length > 0, "the agent-shape zone should have sources to scan");
	assert.deepEqual(
		rule10ImportViolations(zone),
		[],
		"context may import only @earendil-works/pi-durable, @earendil-works/pi-durable/tools, @earendil-works/pi-schema, ../state/index.ts, and ./siblings",
	);
});

ruleTest(10, "(ui) src/ui/ imports only its own files plus the state and composition barrels", () => {
	const zone = sourcesDeep(UI, "ui/");
	assert.ok(zone.length > 0, "the projection zone should have sources to scan");
	assert.deepEqual(
		rule10ImportViolations(zone),
		[],
		"the ui zone may import only ./siblings, ../state/index.ts, and ../composition/index.ts; never pi-durable, storage, or workflow",
	);
});

ruleTest(7, "(projection) src/ui/ names no engine object and writes nothing", () => {
	const zone = sourcesDeep(UI, "ui/");
	assert.ok(zone.length > 0, "the projection zone should have sources to scan");

	// A projection is plain values: no Harness, document watch, observer, write, or signal token appears. The ui suite
	// owns R-8.1's boundary proxy; this covers every ui file, at any depth.
	for (const source of zone) {
		assert.doesNotMatch(
			codeOf(source.text),
			/@earendil-works\/pi-durable|pi-durable\/storage|\bHarness\b|\bwatchDoc\b|\bobserveDoc\b|\btx\.|\.commit\s*\(|\bappendEntry\b|\bcreateTask\b|\bsignal\s*\(/,
			`src/${source.rel} names no engine object and writes nothing: the source supplies plain values`,
		);
	}
});

ruleTest(10, "(files) no src/ file exceeds 500 lines", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(lineCeilingViolations(all), [], "the 500-line ceiling is a hard split signal, not a target");
});

ruleTest(10, "(files) every src/ file opens with a ≥2-line intent comment naming its dependents", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(intentCommentViolations(all), [], "each file states what it does, why it exists, and who depends on it");
});

ruleTest(10, "(files) no src/ file carries a second heading-level marker", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(headingViolations(all), [], "one file = one intent; split a file that grew a second heading");
});

ruleTest(3, "(tasks) definitions live only in src/workflow/, are `espec.`-prefixed, and declare version + migrate", () => {
	const all = sourcesDeep(SRC, "");
	const definitions = all.filter((source) => /\bdefineTask\b/.test(codeOf(source.text)));
	assert.ok(definitions.length >= 5, "the supervisor and its four phase tasks are defined");
	assert.deepEqual(
		rule3TaskViolations(all),
		[],
		"every definition is in the workflow zone and declares version + a real migrate",
	);
});

ruleTest(2, "(AST) a doc family is materialized and written only by its sanctioned files", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(
		rule2WriteViolations(all),
		[],
		"a `tx.doc` call or a field assignment reached through an alias is still a write",
	);
	assert.deepEqual(
		Object.keys(DOC_FAMILY_RULES).sort(),
		docFamilies(all),
		"every doc family in src/state/ needs a writer rule here (AGENTS.md ownership rule 2)",
	);
});

ruleTest(2, "(JobDoc) the family is mentioned only by its definition and the supervisor's writers", () => {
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

	assert.ok(mentioning.includes("workflow/job.ts"), "the supervisor still writes the family");
});

ruleTest(2, "(PlanDoc) the family is mentioned only by its writers, its sanctioned reader, and its projections", () => {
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

	assert.ok(mentioning.includes("composition/controller.ts"), "the admission verbs still write the family");
});

ruleTest(2, "(ProofDoc) the family is written only by workflow/prove.ts", () => {
	const all = sourcesDeep(SRC, "");
	const mentioning = all.filter((source) => /\bProofDoc\b/.test(codeOf(source.text))).map((source) => source.rel);
	assert.ok(mentioning.length > 0, "the family is defined and written somewhere");
	const outside = mentioning.filter((rel) => !PROOF_DOC_FILES.has(rel));
	assert.deepEqual(
		outside,
		[],
		`ProofDoc is written only by workflow/prove.ts; workflow/job.ts and workflow/phase-runs.ts may name the family kind in a receipt, and composition/dashboard-source.ts reads it through observeDoc:\n${outside.join("\n")}`,
	);

	assert.ok(mentioning.includes("workflow/prove.ts"), "PROVE still writes the family");
});

ruleTest(4, "tools, sections, and hooks are defined only in src/context/", () => {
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

ruleTest(5, "evidence checks are conversation-owned child tasks journaled before a gate reads them", () => {
	const all = sourcesDeep(SRC, "");
	const tokens = checkTaskTokens(all);
	assert.deepEqual(tokens, ["CaptureTask", "CommandCheckTask"], "the two evidence checks are defined under workflow/checks/");
	assert.deepEqual(
		rule5CheckSpawnViolations(all),
		[],
		"each check is a conversation-owned child of RED or PROVE and runs the journaling commandCheck sandwich",
	);
});

ruleTest(6, "phase context is a projection of committed documents, never inherited conversation history", () => {
	const all = sourcesDeep(SRC, "");
	for (const rel of PHASE_CONTEXT_FILES) {
		assert.ok(all.some((source) => source.rel === rel), `${rel} exists`);
	}
	assert.deepEqual(
		rule6PhaseContextViolations(all),
		[],
		"each phase configures its own task-owned conversation through the sections seam and reads no carrier transcript",
	);
});

ruleTest(3, "external commands execute only in workflow/checks/ and the two sanctioned sites", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = executionOffenders(all);
	assert.deepEqual(
		offenders,
		[],
		`external commands appear only under workflow/checks/, context/run-tests.ts, and composition/backend-git.ts:\n${offenders.join("\n")}`,
	);
});

ruleTest(3, "(verification) external verification commands execute only in workflow/checks/ and the two sanctioned sites", () => {
	const all = sourcesDeep(SRC, "");
	const offenders = rule3ExecutionViolations(all);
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

ruleTest(3, "git's probes live only in the job backend; reconcile reads through backend.verify and is the sole ReconciliationEvent writer", () => {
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
	assert.deepEqual(rule3GitViolations(all), [], "reconciliation is read-only, and only its sanctioned files name its entry");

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
});

/** Rule 8's proxy: a write outside a commit is the hazard, and `??=` is the partial-document spelling of it. */
ruleTest(8, "no src/ file carries a `??=` partial document write", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(
		rule8Violations(all),
		[],
		"document writes assign whole fields; `(doc.x ??= {})[k] = v` is the shape the engine can silently drop",
	);
});

ruleTest(9, "only the park helpers and the sanctioned phase answer sleep commit `signals`", () => {
	const zone = sourcesDeep(WORKFLOW, "workflow/");
	const holders = zone.filter((source) => /\bsignals\s*:/.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		holders,
		["workflow/needs-human.ts", ...PHASE_SIGNAL_SLEEPS].sort(),
		"gateSleep/parkForHuman own every gate and park sleep; the phase tasks alone may sleep on an answer",
	);
	assert.deepEqual(rule9SignalSleepViolations(zone), [], "no other workflow file carries a `signals:` sleep");
	assert.deepEqual(rule9PhaseAnswerViolations(zone), [], "each phase's signals-carrying sleep is the SubmissionSettled answer");
});

ruleTest(9, "(no deadlines) no src/ sleeping state carries `until` and nothing calls `sleepUntil(`", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(
		rule9DeadlineViolations(all),
		[],
		"gates and parks are signals-only (Z2 deferred, D26): no deadline may be committed or scheduled",
	);
});

ruleTest(11, "`background: true` appears exactly once in src/, in the controller's commitPlan", () => {
	const all = sourcesDeep(SRC, "");
	const anchors = all.filter((source) => /background\s*:\s*true/.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		anchors,
		[ADMISSION_FILE],
		`the one sanctioned background anchor is the controller's commitPlan creating espec.job (R-7.2):\n${anchors.join("\n")}`,
	);
	assert.deepEqual(rule11Violations(all), [], "no other creation site is background");

	// The anchor is a property of admission, not of the tree: it is the token that creates the job, so the file that
	// carries it must also be the one file that creates a task at admission. The AST pass binds the flag to that call
	// instead of merely finding the token somewhere in the file.
	assert.deepEqual(
		rule11AnchorViolations(all),
		[],
		"the controller's one createTask names the JobTask token and carries an inline background: true",
	);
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

ruleTest(1, "(admission) storage, the session lock, and Harness.open live only in src/composition/", () => {
	const all = sourcesDeep(SRC, "");
	assert.deepEqual(
		rule1AdmissionViolations(all),
		[],
		"only composition/ may import pi-durable/storage, take the session lock, or open a Harness",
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
});

ruleTest(1, "(signals) hand signals are delivered only from src/composition/controller.ts", () => {
	const all = sourcesDeep(SRC, "");
	const senders = all.filter((source) => SIGNAL_DELIVERY.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		senders,
		[ADMISSION_FILE],
		`the controller's verbs are the only signal senders (R-7.4):\n${senders.join("\n")}`,
	);
	assert.deepEqual(rule1SignalViolations(all), [], "no other file delivers a hand signal");

	const controller = all.find((source) => source.rel === ADMISSION_FILE);
	assert.ok(controller !== undefined, "the controller exists");
	const code = codeOf(controller.text);
	assert.match(code, /tx\.signal\s*\(/, "the verbs deliver through tx.signal");
	for (const token of ["StartRequest", "SpecApproval", "PromoteRequest", "RetryRequest", "HumanIntervention"]) {
		assert.match(code, new RegExp(`\\b${token}\\b`), `${token} is delivered by a verb`);
	}
});

ruleTest(3, "sha-256 is computed only in src/composition/plan-digest.ts, and every verb's decision carries a digest", () => {
	const all = sourcesDeep(SRC, "");
	const hashers = all.filter((source) => HASHING.test(codeOf(source.text))).map((source) => source.rel);
	assert.deepEqual(
		hashers,
		[DIGEST_FILE],
		`one digest implementation, called only by the controller verbs (R-7.4):\n${hashers.join("\n")}`,
	);
	assert.deepEqual(rule3DigestViolations(all), [], "no other file computes a hash");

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
