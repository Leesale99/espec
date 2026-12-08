/**
 * Architecture guards — the AGENTS.md zone contract as named, runnable assertions over `src/`.
 *
 * What: rule 10's import allowlist, per zone, starting with the vocabulary zone (`src/state/`), which lands with the
 * first code that could cross a zone boundary (Phase 1, AGENTS.md "guards ship with the crossing code").
 * Why: the contract's import direction decays silently under ordinary edits, so a boundary needs an assertion that
 * fails on violation instead of a convention a reviewer must remember. Each rule below is one `node:test` case with
 * the rule's number and subject in its name, so a red run names the broken boundary. Phase 9 completes the suite
 * (every rule, the remaining zones, and the AST upgrade of the sole-writer and import checks); this file is the
 * seed those additions land in, and the matcher below is deliberately one named helper so the upgrade replaces one
 * function instead of every assertion.
 *
 * Scope: every `.ts` file under `src/`, read with `node:fs` — the same type-stripped sources the tests import. The
 * scan is a text proxy today: a specifier built at run time (`import("./" + name)`) is invisible to it, and review
 * owns what a proxy cannot see. Depends on: `node:fs`, `node:path`, `node:test`, `node:assert`. Consumers:
 * `pnpm test` and every reviewer of `src/`.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const STATE = join(SRC, "state");

/** One source file, read once: where it is, and what it says. */
type Source = {
	/** Absolute path. */
	readonly path: string;
	/** `src/`-relative path with forward slashes, for messages. */
	readonly rel: string;
	readonly text: string;
};

/** Every TypeScript source under `directory`, sorted so failures read identically on every run. */
function sourcesUnder(directory: string, prefix: string): Source[] {
	return readdirSync(directory, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
		.map((entry) => {
			const path = join(directory, entry.name);
			return { path, rel: `${prefix}${entry.name}`, text: readFileSync(path, "utf8") };
		})
		.sort((left, right) => left.rel.localeCompare(right.rel));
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
