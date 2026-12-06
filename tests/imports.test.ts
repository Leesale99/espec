/**
 * The architecture contract, enforced by reading the sources (AGENTS.md,
 * MVP.md §11). Every layer may import only the layers below it; a module is
 * entered through its barrel; every file states its intent and stays one
 * coherent intent.
 *
 * Guards: the layer-import matrix, the sole writer of each document family, the
 * sole storage opener, the sole ref mover, barrel-only imports, the top-level
 * intent comment, the 500-line ceiling, and kebab-case file names.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const DOMAIN_DIR = join(SRC_DIR, "domain");
const STORE_DIR = join("runtime", "store");

/** The store module is one directory; any file inside it may open the harness storage. */
function underStore(file: string): boolean {
  return file.startsWith(`${STORE_DIR}/`);
}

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

/** Sources covered by one matrix entry, whether it names a directory or a single file. */
function sourcesFor(entry: string): { file: string; source: string }[] {
  const full = join(SRC_DIR, entry);
  if (statSync(full).isDirectory()) return sourcesUnder(full);
  return [{ file: entry, source: readFileSync(full, "utf8") }];
}

test("only runtime/store/ modules may open the harness storage", () => {
  const sources = sourcesUnder(SRC_DIR);
  assert.ok(sources.length > 0, "expected sources");
  assert.ok(
    sources.some(({ file }) => file === join("runtime", "store", "open.ts")),
    "the directory scan covers runtime/store/open.ts too",
  );

  for (const { file, source } of sources) {
    const specifiers = importSpecifiers(source);
    for (const specifier of specifiers) {
      if (specifier.startsWith("@earendil-works/pi-durable/storage")) {
        assert.ok(
          underStore(file),
          `${file} must not import "${specifier}"; only runtime/store/ modules may open the harness storage`,
        );
      }
    }
    if (/\bHarness\s*\.\s*open\s*\(/.test(source)) {
      assert.ok(
        underStore(file),
        `${file} must not call Harness.open(); only runtime/store/ modules may open the harness storage`,
      );
    }
  }
});

/** The four operations procedures; every one is covered by the layer matrix. */
const OPERATIONS_FILES = [
  join("operations", "red.ts"),
  join("operations", "green.ts"),
  join("operations", "prove.ts"),
  join("operations", "promote.ts"),
] as const;

interface LayerRule {
  /** The layer boundary named in a failure message. */
  readonly boundary: string;
  /** Directories or files under `src/` whose relative imports this rule covers. */
  readonly files: readonly string[];
  /** Import roots (relative to `src/`) these files must never reach. */
  readonly forbidden: readonly string[];
  /** When set, every relative import must instead resolve inside this root. */
  readonly only?: string;
  /** Domain rule: plain data, so no CommonJS `require()` either. */
  readonly rejectRequire?: boolean;
  /** Files that must exist, so a rule cannot silently cover nothing. */
  readonly witnesses: readonly string[];
}

/**
 * Forbidden import roots per layer (AGENTS.md, MVP.md §11). Interface barrels
 * (`index.ts`, `export.ts`) are exempt: they exist to re-export everything.
 */
const LAYER_RULES: readonly LayerRule[] = [
  {
    boundary: "domain/",
    files: ["domain"],
    forbidden: [],
    only: "domain",
    rejectRequire: true,
    witnesses: [join("domain", "models.ts"), join("domain", "phase.ts"), join("domain", "errors.ts")],
  },
  {
    boundary: "git/",
    files: ["git"],
    forbidden: ["workflow", "operations", "app", "execution"],
    witnesses: [join("git", "promote.ts"), join("git", "capture.ts"), join("git", "verify.ts")],
  },
  {
    boundary: "execution/",
    files: ["execution"],
    forbidden: ["workflow", "operations", "app"],
    witnesses: [join("execution", "checks.ts"), join("execution", "agent", "index.ts")],
  },
  {
    boundary: "operations/",
    files: OPERATIONS_FILES,
    forbidden: ["app", "workflow"],
    witnesses: OPERATIONS_FILES,
  },
  {
    boundary: "workflow/",
    files: ["workflow"],
    forbidden: ["app"],
    witnesses: [join("workflow", "plan.ts"), join("workflow", "job", "index.ts")],
  },
  {
    boundary: "app/",
    files: ["app"],
    forbidden: ["operations", "git"],
    witnesses: [join("app", "app.ts"), join("app", "commands.ts"), join("app", "views", "plan.ts")],
  },
  {
    boundary: "cli.ts",
    files: ["cli.ts"],
    // `git/` is allowed: the read-only `espec log` verb dynamically imports
    // git/materialize.ts for changed paths. The CLI still never calls an
    // operation; the workflow owns those.
    forbidden: ["operations"],
    witnesses: ["cli.ts"],
  },
];

function assertNoImportsInto(
  file: string,
  source: string,
  forbidden: readonly string[],
  boundary: string,
): void {
  const fromDir = join(SRC_DIR, dirname(file));
  for (const specifier of importSpecifiers(source)) {
    if (!specifier.startsWith(".")) continue;
    const target = relative(SRC_DIR, resolve(fromDir, specifier));
    for (const dir of forbidden) {
      assert.ok(
        target !== dir && !target.startsWith(`${dir}/`),
        `${file} must not import ${dir}/ ("${specifier}"); the ${boundary} boundary forbids it (AGENTS.md, MVP.md §11)`,
      );
    }
  }
}

test("every layer imports only from the layers below it (MVP.md §11)", () => {
  for (const rule of LAYER_RULES) {
    const covered = rule.files.flatMap((entry) => sourcesFor(entry));
    assert.ok(covered.length > 0, `the ${rule.boundary} scan covers sources`);
    for (const witness of rule.witnesses) {
      assert.ok(
        covered.some(({ file }) => file === witness),
        `the ${rule.boundary} scan covers ${witness} too`,
      );
    }
    for (const { file, source } of covered) {
      if (rule.rejectRequire === true) {
        assert.ok(!/\brequire\s*\(/.test(source), `${file} must not use require()`);
      }
      assertNoImportsInto(file, source, rule.forbidden, rule.boundary);

      const only = rule.only;
      if (only === undefined) continue;
      const root = join(SRC_DIR, only);
      const fromDir = join(SRC_DIR, dirname(file));
      for (const specifier of importSpecifiers(source)) {
        assert.ok(
          specifier.startsWith("."),
          `${file} must not import "${specifier}"; the ${rule.boundary} boundary allows only relative imports inside it (AGENTS.md)`,
        );
        const inside = relative(root, resolve(fromDir, specifier));
        assert.ok(
          inside.length > 0 && !inside.startsWith("..") && !isAbsolute(inside),
          `${file} must not import outside ${rule.boundary}: "${specifier}" (AGENTS.md)`,
        );
      }
    }
  }
});

test("operations write no phase field", () => {
  for (const file of OPERATIONS_FILES) {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    assert.ok(!/\.phase\s*=/.test(source), `${file} must not assign a phase`);
  }
});

test("only workflow/job/ modules may assign a phase field", () => {
  // The lifecycle is one directory: every step module under `workflow/job/` writes
  // the phase it owns, and nothing outside it may.
  const allowed = join("workflow", "job");
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    if (!/\.phase\s*=(?!=)/.test(source)) continue;
    assert.ok(
      file.startsWith(`${allowed}/`),
      `${file} assigns a phase; only workflow/job/ modules may`,
    );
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

// operations/prove.ts is the only writer; runtime/store/docs.ts declares the empty `verdict` in `ProofDoc.initial`.
const PROOF_VERDICT_FILE = join("operations", "prove.ts");

test("only operations/prove.ts and runtime/store/ assign a verdict field (MVP.md §11, dependency rule 4)", () => {
  for (const { file, source } of sourcesUnder(SRC_DIR)) {
    // Value-bearing fields only: a bare type declaration such as domain/models.ts's `verdict: "passed" | "failed";` is not a write.
    if (!/\bverdict\s*:[^;\n]*[,}]/.test(withoutComments(source))) continue;
    assert.ok(
      file === PROOF_VERDICT_FILE || underStore(file),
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

test("app and cli reach pi-durable through runtime/store/, not directly", () => {
  const sources = [...sourcesUnder(join(SRC_DIR, "app")), { file: "cli.ts", source: readFileSync(join(SRC_DIR, "cli.ts"), "utf8") }];
  for (const { file, source } of sources) {
    for (const specifier of importSpecifiers(source)) {
      assert.ok(
        !specifier.startsWith("@earendil-works/pi-durable"),
        `${file} must not import "${specifier}"; use runtime/store/index.ts`,
      );
    }
  }
});

test("src/ reaches another module only through its barrel index.ts (AGENTS.md)", () => {
  const sources = sourcesUnder(SRC_DIR);
  assert.ok(sources.length > 0, "expected sources");
  assert.ok(
    sources.some(({ file }) => file === join("workflow", "job", "steps", "red.ts")),
    "the scan covers a module internal such as workflow/job/steps/red.ts",
  );

  for (const { file, source } of sources) {
    const fromDir = join(SRC_DIR, dirname(file));
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith(".")) continue;
      const target = resolve(fromDir, specifier);
      const targetDir = dirname(target);
      const barrel = join(targetDir, "index.ts");
      if (!existsSync(barrel)) continue;

      // Internals are visible inside the module: a file under the module root may
      // import any of its siblings (e.g. steps/red.ts importing ../state.ts).
      const fromModuleRoot = relative(targetDir, join(SRC_DIR, file));
      if (fromModuleRoot.length > 0 && !fromModuleRoot.startsWith("..") && !isAbsolute(fromModuleRoot)) continue;

      assert.equal(
        target,
        barrel,
        `${file} must import ${relative(SRC_DIR, barrel)} ("${specifier}"); only a module's barrel is public outside the module (AGENTS.md)`,
      );
    }
  }
});

const TOP_LEVEL_COMMENT = /^(?:#![^\n]*\n)?\/\*\*/;

test("every source file starts with a top-level intent comment (AGENTS.md)", () => {
  const sources = sourcesUnder(SRC_DIR).filter(({ file }) => !file.endsWith(".d.ts"));
  assert.ok(sources.length > 0, "expected sources");
  assert.ok(
    sources.some(({ file }) => file === join("runtime", "store", "open.ts")),
    "the scan covers runtime/store/open.ts too",
  );
  assert.ok(
    sources.some(({ file }) => file === "cli.ts"),
    "the scan covers cli.ts and its shebang line too",
  );

  for (const { file, source } of sources) {
    assert.ok(
      TOP_LEVEL_COMMENT.test(source),
      `${file} must start with a /** comment stating what it does, why it exists, and who depends on it (AGENTS.md)`,
    );
  }
});

const MAX_FILE_LINES = 500;

test("no source file exceeds the 500-line ceiling (AGENTS.md)", () => {
  const sources = sourcesUnder(SRC_DIR);
  assert.ok(sources.length > 0, "expected sources");
  for (const { file, source } of sources) {
    const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
    assert.ok(
      lines <= MAX_FILE_LINES,
      `${file} is ${String(lines)} lines; 500 is a hard ceiling (AGENTS.md: split when coherence breaks, never for length)`,
    );
  }
});

const SOURCE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:d\.)?ts$/;

test("source file names are lowercase kebab-case (AGENTS.md)", () => {
  const sources = sourcesUnder(SRC_DIR);
  assert.ok(sources.length > 0, "expected sources");
  assert.ok(
    sources.some(({ file }) => file === join("workflow", "job", "steps", "spec-gate.ts")),
    "the scan covers workflow/job/steps/spec-gate.ts too",
  );
  assert.ok(
    sources.some(({ file }) => file === join("runtime", "proper-lockfile.d.ts")),
    "the scan covers declaration files too",
  );

  for (const { file } of sources) {
    assert.match(
      basename(file),
      SOURCE_NAME,
      `${file} must be lowercase kebab-case naming the use case (AGENTS.md)`,
    );
  }
});
