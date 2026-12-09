/**
 * The dependency pins: the five `@earendil-works/*` packages sit at exactly `1.8.0`, `proper-lockfile` at
 * exactly `4.1.2`, and the lockfile resolves exactly one version of each.
 *
 * Why: the whole plan is written against one pi-durable surface — the 1.8.0 vocabulary and the example corpus
 * that documents it — so an unpinned range would let the ground move under every later phase without a diff.
 * A collective version bump is a contract change, and this test is what makes that change deliberate instead
 * of an install accident. It reads the files at test runtime (no build step, no YAML dependency) and fails on
 * any `^`, `~`, `>`, `*`, `latest`, or second resolved version.
 *
 * Depends on: only `node:*` builtins and the repository's `package.json` / `pnpm-lock.yaml`.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** The repository root, from this file's location (`tests/` → `..`). */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** What each dependency must be pinned to, exactly. */
const PINS: Readonly<Record<string, string>> = {
	"@earendil-works/chord": "1.8.0",
	"@earendil-works/pi-ai": "1.8.0",
	"@earendil-works/pi-durable": "1.8.0",
	"@earendil-works/pi-schema": "1.8.0",
	"@earendil-works/pi-tui": "1.8.0",
	"proper-lockfile": "4.1.2",
};

/** A version with no range syntax: three numeric parts and nothing else. */
const EXACT = /^\d+\.\d+\.\d+$/;

type PackageJson = {
	readonly scripts?: Readonly<Record<string, string>>;
	readonly dependencies?: Readonly<Record<string, string>>;
	readonly devDependencies?: Readonly<Record<string, string>>;
};

test("package.json pins every engine dependency exactly", async () => {
	const manifest = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as PackageJson;
	const dependencies = manifest.dependencies ?? {};

	for (const [name, version] of Object.entries(PINS)) {
		const specifier = dependencies[name];
		assert.ok(typeof specifier === "string", `${name} is a runtime dependency`);
		assert.match(specifier, EXACT, `${name} is pinned without a range: "${specifier}"`);
		assert.equal(specifier, version, `${name} is pinned to ${version}`);
	}

	assert.equal(manifest.scripts?.test, "node --test", "tests run on Node's own runner");
	assert.equal(
		manifest.scripts?.typecheck,
		"tsc -p tsconfig.json --noEmit && tsc -p tsconfig.scripts.json",
		"typecheck is a no-emit tsc run over `src` and `scripts`",
	);
});

test("pnpm-lock.yaml resolves exactly one version of every engine dependency", async () => {
	const lockfile = await readFile(join(ROOT, "pnpm-lock.yaml"), "utf8");

	for (const [name, version] of Object.entries(PINS)) {
		const specifier = importerSpecifier(lockfile, name);
		assert.equal(specifier, version, `the lockfile's importer records the exact specifier for ${name}`);

		const resolved = resolvedVersions(lockfile, name);
		assert.equal(resolved.length, 1, `${name} resolves to one version, not ${JSON.stringify(resolved)}`);
		assert.equal(resolved[0], version, `${name} resolves to ${version}`);
	}
});

/** The `specifier:` the root importer records for `name`, across every YAML document in the lockfile. */
function importerSpecifier(lockfile: string, name: string): string | undefined {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`^\\s+'?${escaped}'?:\\n\\s+specifier: (\\S+)\\s*$`, "m").exec(lockfile);
	return match?.[1];
}

/**
 * The distinct versions `packages:` resolves for `name`: the resolution keys are `<name>@<version>`, optionally
 * carrying a peer suffix, so the version is what follows the last `@` before any `(`.
 */
function resolvedVersions(lockfile: string, name: string): string[] {
	const versions = new Set<string>();
	let inPackages = false;
	for (const line of lockfile.split("\n")) {
		if (/^packages:\s*$/.test(line)) {
			inPackages = true;
			continue;
		}
		if (inPackages && /^\S/.test(line)) inPackages = false;
		if (!inPackages) continue;
		const key = /^ {2}'?([^']+)'?:\s*$/.exec(line)?.[1];
		if (key === undefined) continue;
		const at = key.lastIndexOf("@");
		if (at <= 0 || key.slice(0, at) !== name) continue;
		const version = key.slice(at + 1).split("(")[0];
		if (version !== undefined) versions.add(version);
	}
	return [...versions];
}
