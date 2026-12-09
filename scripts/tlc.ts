/**
 * `pnpm tla` — model-check every `spec/*.cfg` with TLC, one invocation per configuration.
 *
 * Why: the mechanism specs in `spec/` (design ledger D22) are the only place the machine's crash-critical interleavings
 * are checked exhaustively, and they are deliberately *not* part of `pnpm test` (a JDK is not a test dependency). This
 * runner is the one command that runs them: it finds `tla2tools.jar` (from `$TLA2TOOLS`, a jar path or the directory
 * holding it, or a repo `.tla/` directory), pairs each `.cfg` with its `.tla`, and exits non-zero if TLC reports an
 * error, an invariant violation, a property violation, or a deadlock — so a green run is the spec's own exit bar.
 *
 * TLC's exit code alone is not trusted: it is version-dependent, and the macOS `java` stub exits 0 while printing
 * "Unable to locate a Java Runtime". The runner therefore checks that `java -version` produces a version string and
 * scans TLC's output for a failure marker as well.
 * Depends on: `node:child_process`, `node:fs`, `node:path`, and a Java 11+ runtime. Consumers: a developer or CI with a
 * JDK, per `docs/PLAN_FROM_ZERO.md` ("TLC is not part of a phase's exit bar — run where a JDK exists").
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SPEC = join(ROOT, "spec");
/** TLC's own failure spellings: a violated invariant/property, a deadlock, a parse error, or a crashed JVM. */
const FAILURE = /Error:|violated|Deadlock reached|Exception in thread/;

/** A usable java executable, or undefined: the macOS stub exits 0 while reporting it cannot find a runtime. */
function javaCommand(): string | undefined {
	const probe = spawnSync("java", ["-version"], { encoding: "utf8" });
	if (probe.error !== undefined) return undefined;
	const text = `${probe.stdout ?? ""}${probe.stderr ?? ""}`;
	return /version "\d+/.test(text) ? "java" : undefined;
}

/** `tla2tools.jar`: `$TLA2TOOLS` (jar or directory), else a repo `.tla/` directory, else the repo root. */
function tla2tools(): string | undefined {
	const fromEnv = process.env.TLA2TOOLS;
	if (fromEnv !== undefined && fromEnv.trim() !== "") {
		const path = resolve(fromEnv.trim());
		if (path.endsWith(".jar") && existsSync(path)) return path;
		const nested = join(path, "tla2tools.jar");
		if (existsSync(nested)) return nested;
		return undefined;
	}
	for (const candidate of [join(ROOT, ".tla", "tla2tools.jar"), join(ROOT, "tla2tools.jar")]) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

const configs = readdirSync(SPEC)
	.filter((name) => name.endsWith(".cfg"))
	.sort();
if (configs.length === 0) {
	console.error(`no spec/*.cfg found under ${SPEC}`);
	process.exit(1);
}

const java = javaCommand();
const jar = tla2tools();
if (java === undefined || jar === undefined) {
	console.error("TLC needs a Java 11+ runtime and tla2tools.jar.");
	console.error(`  java: ${java === undefined ? "not runnable on PATH" : "ok"}`);
	console.error(`  tla2tools.jar: ${jar === undefined ? "not found" : jar}`);
	console.error("Install a JDK, then put tla2tools.jar in .tla/ (or the repo root) or set TLA2TOOLS to it.");
	process.exit(1);
}

let failed = 0;
for (const config of configs) {
	const module = `${config.slice(0, -".cfg".length)}.tla`;
	const modulePath = join(SPEC, module);
	if (!existsSync(modulePath)) {
		console.error(`${config} has no module ${module}`);
		failed += 1;
		continue;
	}
	console.log(`\n== TLC ${module} (${config})`);
	const run = spawnSync(
		java,
		["-cp", jar, "tlc2.TLC", "-cleanup", "-workers", "auto", "-config", join(SPEC, config), modulePath],
		{ encoding: "utf8" },
	);
	const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
	process.stdout.write(output);
	const reported = FAILURE.test(output);
	if (run.status !== 0 || reported) {
		console.error(`== ${config}: FAILED (exit ${String(run.status)}${reported ? ", TLC reported an error" : ""})`);
		failed += 1;
		continue;
	}
	console.log(`== ${config}: ok`);
}

if (failed > 0) {
	console.error(`\n${failed} of ${configs.length} specification(s) failed`);
	process.exit(1);
}
console.log(`\nall ${configs.length} specification(s) ok`);
