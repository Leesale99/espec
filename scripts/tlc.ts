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
 * scans TLC's output for a failure marker as well. Each run gets a fresh TLC metadata directory under the system temp
 * dir (`-metadir` for its states, `-teSpecOutDir` for the trace spec an error produces), so neither a clean nor a
 * failing run writes into the repo tree; that directory is pruned on a clean run, kept (and named) when TLC reports an
 * error, so the trace spec survives. Java also starts with the parallel (throughput) GC TLA+ recommends on Java 11+,
 * which is what keeps a clean run free of TLC's collector warning. Java itself is discovered rather than assumed: the
 * runner takes `java` on PATH when it reports a real version 11 or newer, else the macOS system JDK via
 * `/usr/libexec/java_home`, else a Homebrew `openjdk` formula (`/opt/homebrew/opt/openjdk*` before
 * `/usr/local/opt/openjdk*`, unversioned before versioned, versions descending). Every candidate must pass the same
 * version probe and the resolved path is spawned directly, so the stub is never selected and PATH is never mutated.
 * Depends on: `node:child_process`, `node:fs`, `node:os`, `node:path`, and a Java 11+ runtime. Consumers: a developer or
 * CI with a JDK, per `docs/history/PLAN_FROM_ZERO.md` ("TLC is not part of a phase's exit bar — run where a JDK exists").
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SPEC = join(ROOT, "spec");
/** TLC's own failure spellings: a violated invariant/property, a deadlock, a parse error, or a crashed JVM. */
const FAILURE = /Error:|violated|Deadlock reached|Exception in thread/;

/** Homebrew's opt prefixes, Apple Silicon first; the versioned `openjdk` formulas live under each. */
const HOMEBREW_OPT = ["/opt/homebrew/opt", "/usr/local/opt"];

/**
 * The one runtime test: the macOS stub exits without a version, so only a real `java -version` reporting 11 or newer
 * qualifies — TLC's recommended collector flags (`-XX:+UseParallelGC`) and the toolchain both assume Java 11+.
 */
function usableJava(executable: string): boolean {
	const probe = spawnSync(executable, ["-version"], { encoding: "utf8" });
	if (probe.error !== undefined) return false;
	const text = `${probe.stdout ?? ""}${probe.stderr ?? ""}`;
	const match = /version "(\d+)(?:\.(\d+))?/.exec(text);
	if (match === null) return false;
	// The legacy scheme spells the major second (`1.8.0_402` is Java 8); the modern one spells it first (`21.0.13.1`).
	const major = match[1] === "1" ? Number(match[2] ?? 0) : Number(match[1]);
	return major >= 11;
}

/** Homebrew `openjdk` formulas under one opt prefix: unversioned first, then versions descending. */
function homebrewCandidates(prefix: string): string[] {
	let names: string[];
	try {
		names = readdirSync(prefix).filter((name) => name === "openjdk" || name.startsWith("openjdk@"));
	} catch {
		return [];
	}
	const rank = (name: string): number => {
		const formula = name.slice("openjdk".length);
		if (formula === "") return Number.POSITIVE_INFINITY;
		return Number(formula.replace(/^@/, "").split(".")[0]);
	};
	names.sort((a, b) => rank(b) - rank(a) || a.localeCompare(b));
	return names.map((name) => join(prefix, name, "bin", "java"));
}

/**
 * The java executable to spawn, or undefined plus the locations probed: PATH, the macOS system JDK, then Homebrew.
 * The macOS stub exits 0 while reporting it cannot find a runtime, so a candidate that fails the version probe (no
 * version string, or a major below the toolchain's Java 11) is never trusted — the resolved path is used for every run
 * and PATH itself is left alone.
 */
function javaCommand(): { java?: string; probed: string[] } {
	const probed = ["java on PATH"];
	if (usableJava("java")) return { java: "java", probed };

	const javaHome = "/usr/libexec/java_home";
	probed.push(javaHome);
	if (existsSync(javaHome)) {
		const found = spawnSync(javaHome, [], { encoding: "utf8" });
		const home = (found.stdout ?? "").trim();
		if (found.status === 0 && home !== "") {
			const candidate = join(home, "bin", "java");
			if (existsSync(candidate) && usableJava(candidate)) return { java: candidate, probed };
		}
	}

	for (const prefix of HOMEBREW_OPT) {
		if (!existsSync(prefix)) continue;
		probed.push(join(prefix, "openjdk*/bin/java"));
		for (const candidate of homebrewCandidates(prefix)) {
			if (existsSync(candidate) && usableJava(candidate)) return { java: candidate, probed };
		}
	}
	return { probed };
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

const { java, probed } = javaCommand();
const jar = tla2tools();
if (java === undefined || jar === undefined) {
	console.error("TLC needs a Java 11+ runtime and tla2tools.jar.");
	console.error(`  java: ${java === undefined ? `no Java 11+ found in ${probed.join(", ")}` : java}`);
	console.error(`  tla2tools.jar: ${jar === undefined ? "not found" : jar}`);
	console.error("Install a JDK (`brew install openjdk@21`), then put tla2tools.jar in .tla/ (or the repo root)");
	console.error("or set TLA2TOOLS to it.");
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
	const metaDir = mkdtempSync(join(tmpdir(), "espec-tla-"));
	const run = spawnSync(
		java,
		[
			"-XX:+UseParallelGC",
			"-cp",
			jar,
			"tlc2.TLC",
			"-cleanup",
			"-metadir",
			metaDir,
			"-teSpecOutDir",
			metaDir,
			"-workers",
			"auto",
			"-config",
			join(SPEC, config),
			modulePath,
		],
		{ encoding: "utf8" },
	);
	const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
	process.stdout.write(output);
	const reported = FAILURE.test(output);
	if (run.status !== 0 || reported) {
		console.error(`== ${config}: FAILED (exit ${String(run.status)}${reported ? ", TLC reported an error" : ""})`);
		console.error(`   kept TLC metadata and trace spec: ${metaDir}`);
		failed += 1;
		continue;
	}
	rmSync(metaDir, { recursive: true, force: true });
	console.log(`== ${config}: ok`);
}

if (failed > 0) {
	console.error(`\n${failed} of ${configs.length} specification(s) failed`);
	process.exit(1);
}
console.log(`\nall ${configs.length} specification(s) ok`);

