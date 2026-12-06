/**
 * Dependency rule 1 (MVP.md §11): `domain` imports nothing effectful. Enforced
 * by reading the source and checking every import specifier stays inside
 * `src/domain/`.
 *
 * Phase 1 adds the storage-opener guard: `runtime/store.ts` is the only module
 * under `src/` that imports pi-durable's storage adapter or calls `Harness.open`.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const DOMAIN_DIR = join(SRC_DIR, "domain");
const STORE_FILE = join("runtime", "store.ts");

function importSpecifiers(source: string): string[] {
  const patterns = [/\bfrom\s*["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']/g, /^\s*import\s*["']([^"']+)["']/gm];
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) found.add(specifier);
    }
  }
  return [...found];
}

/** Source with comments removed, so prose citing a rule never trips the guard enforcing it. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function sourcesUnder(dir: string): { file: string; source: string }[] {
  const found: { file: string; source: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourcesUnder(full));
    } else if (entry.name.endsWith(".ts")) {
      found.push({ file: relative(SRC_DIR, full), source: readFileSync(full, "utf8") });
    }
  }
  return found;
}

test("domain imports nothing outside domain/", () => {
  const sources = sourcesUnder(DOMAIN_DIR);
  assert.ok(sources.length > 0, "expected domain sources");

  for (const { file, source } of sources) {
    for (const specifier of importSpecifiers(source)) {
      assert.ok(specifier.startsWith("."), `${file} must not import "${specifier}"`);
      const target = resolve(DOMAIN_DIR, specifier);
      const inside = relative(DOMAIN_DIR, target);
      assert.ok(
        inside.length > 0 && !inside.startsWith("..") && !isAbsolute(inside),
        `${file} must not import outside domain/: "${specifier}"`,
      );
    }
    assert.ok(!/\brequire\s*\(/.test(source), `${file} must not use require()`);
  }
});

test("runtime/store.ts is the only module that opens the harness storage", () => {
  const sources = sourcesUnder(SRC_DIR);
  assert.ok(sources.length > 0, "expected sources");

  for (const { file, source } of sources) {
    const specifiers = importSpecifiers(source);
    for (const specifier of specifiers) {
      if (specifier.startsWith("@earendil-works/pi-durable/storage")) {
        assert.equal(file, STORE_FILE, `${file} must not import "${specifier}"; use runtime/store.ts`);
      }
    }
    if (/\bHarness\s*\.\s*open\s*\(/.test(source)) {
      assert.equal(file, STORE_FILE, `${file} must not call Harness.open(); use runtime/store.ts`);
    }
  }
});

function assertNoImportsInto(file: string, source: string, forbidden: readonly string[]): void {
  const fromDir = join(SRC_DIR, dirname(file));
  for (const specifier of importSpecifiers(source)) {
    if (!specifier.startsWith(".")) continue;
    const target = relative(SRC_DIR, resolve(fromDir, specifier));
    for (const dir of forbidden) {
      assert.ok(
        target !== dir && !target.startsWith(`${dir}/`),
        `${file} must not import ${dir}/ ("${specifier}")`,
      );
    }
  }
}

test("git imports no workflow, operations, or app module", () => {
  const sources = sourcesUnder(join(SRC_DIR, "git"));
  assert.ok(
    sources.some(({ file }) => file === join("git", "promote.ts")),
    "the directory scan covers git/promote.ts too",
  );
  for (const { file, source } of sources) {
    assertNoImportsInto(file, source, ["workflow", "operations", "app"]);
  }
});

test("execution agent and checks import no workflow, operations, or app module", () => {
  for (const file of [join("execution", "agent.ts"), join("execution", "checks.ts")]) {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    assertNoImportsInto(file, source, ["workflow", "operations", "app"]);
  }
});

test("operations import no app or workflow module and write no phase", () => {
  for (const file of [
    join("operations", "red.ts"),
    join("operations", "green.ts"),
    join("operations", "prove.ts"),
    join("operations", "promote.ts"),
  ]) {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    assertNoImportsInto(file, source, ["app", "workflow"]);
    assert.ok(!/\.phase\s*=/.test(source), `${file} must not assign a phase`);
  }
});

test("workflow/job.ts is the only module assigning a phase field", () => {
  const allowed = join("workflow", "job.ts");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    if (!/\.phase\s*=(?!=)/.test(source)) continue;
    assert.equal(file, allowed, `${file} assigns a phase; only workflow/job.ts may`);
  }
});

test("workflow/plan.ts is the only module that writes plans (MVP.md §11, dependency rule 3)", () => {
  const allowed = join("workflow", "plan.ts");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    if (!/\bdoc\s*\(\s*PlanDoc\b/.test(source) && !/\bsavePlan\b/.test(source)) continue;
    assert.equal(file, allowed, `${file} writes a Plan; only workflow/plan.ts may`);
  }
});

test("operations/prove.ts is the only module that writes a Proof (MVP.md §11, dependency rule 4)", () => {
  const allowed = join("operations", "prove.ts");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    if (!/\bdoc\s*\(\s*ProofDoc\b/.test(withoutComments(source))) continue;
    assert.equal(file, allowed, `${file} writes a Proof; only operations/prove.ts may (dependency rule 4)`);
  }
});

// operations/prove.ts is the only writer; runtime/store.ts declares the empty `verdict` in `ProofDoc.initial`.
const PROOF_VERDICT_FILES = [join("operations", "prove.ts"), join("runtime", "store.ts")] as const;

test("only operations/prove.ts and runtime/store.ts assign a verdict field (MVP.md §11, dependency rule 4)", () => {
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    // Value-bearing fields only: a bare type declaration such as domain/models.ts's `verdict: "passed" | "failed";` is not a write.
    if (!/\bverdict\s*:[^;\n]*[,}]/.test(withoutComments(source))) continue;
    assert.ok(
      (PROOF_VERDICT_FILES as readonly string[]).includes(file),
      `${file} assigns a verdict; only operations/prove.ts may write a Proof (dependency rule 4)`,
    );
  }
});

test("operations/prove.ts is the only module that imports git/verify.ts (MVP.md §11, dependency rule 4)", () => {
  const allowed = join("operations", "prove.ts");
  const verify = join("git", "verify.ts");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    const fromDir = join(SRC_DIR, dirname(file));
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith(".")) continue;
      if (relative(SRC_DIR, resolve(fromDir, specifier)) !== verify) continue;
      assert.equal(file, allowed, `${file} imports git/verify.ts; only operations/prove.ts may verify specs (dependency rule 4)`);
    }
  }
});

test("git/promote.ts is the only module that moves refs/heads/ (MVP.md §11, dependency rule 4)", () => {
  const allowed = join("git", "promote.ts");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    // The branch form only: git/capture.ts legitimately writes `refs/espec/` retention refs.
    const code = withoutComments(source);
    if (!/\bupdate-ref\b/.test(code) || !/refs\/heads\//.test(code)) continue;
    assert.equal(
      file,
      allowed,
      `${file} runs update-ref against refs/heads/; only git/promote.ts may move the branch (dependency rule 4)`,
    );
  }
});

test("operations/promote.ts is the only module that imports git/promote.ts (MVP.md §11, dependency rule 4)", () => {
  const allowed = join("operations", "promote.ts");
  const helper = join("git", "promote.ts");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    // The package entry point re-exports the helper; a re-export is not a caller.
    if (file === "index.ts") continue;
    const fromDir = join(SRC_DIR, dirname(file));
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith(".")) continue;
      if (relative(SRC_DIR, resolve(fromDir, specifier)) !== helper) continue;
      assert.equal(
        file,
        allowed,
        `${file} imports git/promote.ts; only operations/promote.ts may promote (dependency rule 4)`,
      );
    }
  }
});

test("workflow/plan.ts imports no app module (MVP.md §11)", () => {
  const file = join("workflow", "plan.ts");
  const source = readFileSync(join(SRC_DIR, file), "utf8");
  assertNoImportsInto(file, source, ["app"]);
});

test("app and cli reach pi-durable through store.ts, not directly", () => {
  const sources = [...sourcesUnder(join(SRC_DIR, "app")), { file: "cli.ts", source: readFileSync(join(SRC_DIR, "cli.ts"), "utf8") }];
  for (const { file, source } of sources) {
    for (const specifier of importSpecifiers(source)) {
      assert.ok(
        !specifier.startsWith("@earendil-works/pi-durable"),
        `${file} must not import "${specifier}"; use runtime/store.ts`,
      );
    }
  }
});

test("app imports no operations or git module (MVP.md §6, dependency rule 3)", () => {
  const sources = sourcesUnder(join(SRC_DIR, "app"));
  assert.ok(sources.length >= 3, "expected the app sources");
  for (const { file, source } of sources) {
    assertNoImportsInto(file, source, ["operations", "git"]);
  }
});
