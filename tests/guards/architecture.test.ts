/**
 * Architecture guards: the zone boundaries in AGENTS.md, asserted over `src/` as plain text.
 *
 * Why: the contract's import direction and ownership rules decay silently under ordinary edits, so each
 * rule here is a named assertion that fails on violation instead of a convention in review. There is no
 * AST dependency on purpose: the guards must run with `node --test` alone, on the same type-stripped
 * sources the tests import.
 *
 * Scope: every `.ts` file under `src/`, read with `fs`. All five zones exist (composition, state, workflow, context,
 * ui); the admission zone (`composition/`) is the only one that may import storage, take the session lock, open a
 * Harness, or deliver a signal. The agent-shape (`context/`) rules hold as before; external commands are reachable
 * through the task environment in `workflow/checks/` (verification) and, by the two sanctioned exceptions recorded in
 * AGENTS.md rule 3, in `workflow/promote.ts` (the memo-keyed promotion effect) and `context/run-tests.ts` (a
 * replay-safe capability call that runs the plan's own declared capture command).
 *
 * These are text proxies, not an AST pass. Two limits are deliberate and documented at their rules: the
 * sole-writer rule recognizes a document value by the variable name the family is bound to (`job`, `proof`, …),
 * so an alias (`const j = job`) can hide a write; and the import scanner reads specifiers statically, so an
 * alias of the commit transaction (`const t = tx; t.doc(JobDoc, …)`) is invisible to it. Both are accepted
 * because the guards must run with `node --test` alone; review still owns what a proxy cannot see.
 *
 * Depends on: `node:fs`, `node:path`, `node:test`. Consumers: `pnpm test` and every reviewer of `src/`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const WORKFLOW = join(SRC, "workflow");
const CHECKS = join(WORKFLOW, "checks");
const CONTEXT = join(SRC, "context");
const COMPOSITION = join(SRC, "composition");
const STATE = join(SRC, "state");
const UI = join(SRC, "ui");

type Source = {
  /** Absolute path. */
  path: string;
  /** Repository-relative path, with forward slashes, for messages and prefix tests. */
  rel: string;
  text: string;
};

function walk(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...walk(path));
    else if (entry.isFile() && entry.name.endsWith(".ts")) found.push(path);
  }
  return found;
}

/** Every TypeScript source in `src/`, sorted so failures read identically on every run. */
function sources(): Source[] {
  return walk(SRC)
    .sort()
    .map((path) => ({
      path,
      rel: relative(SRC, path).split(sep).join("/"),
      text: readFileSync(path, "utf8"),
    }));
}

/** True for a source under the admission zone. */
function isComposition(source: Source): boolean {
  return source.path.startsWith(COMPOSITION + sep);
}

/** True for a source under the workflow zone. */
function isWorkflow(source: Source): boolean {
  return source.path.startsWith(WORKFLOW + sep);
}

/** True for the evidence-check part of the workflow zone. */
function isChecks(source: Source): boolean {
  return source.path.startsWith(CHECKS + sep);
}

/** True for a source under the agent-shape zone. */
function isContext(source: Source): boolean {
  return source.path.startsWith(CONTEXT + sep);
}

/** True for a source under the vocabulary zone. */
function isState(source: Source): boolean {
  return source.path.startsWith(STATE + sep);
}

/** True for a source under the projection zone. */
function isUi(source: Source): boolean {
  return source.path.startsWith(UI + sep);
}

/**
 * Import specifiers of one source: static `import`/`export ... from`, bare `import "x"`, dynamic
 * `import("x")`, and CommonJS `require("x")`. A comment that merely mentions a module is not an import, which
 * is why this looks for the keyword adjacent to the string rather than for the string alone.
 *
 * `createRequire(...)` builds a require whose argument is a path or `import.meta.url`, never the module specifier,
 * so nothing can be read statically. It is surfaced as a synthetic specifier that no zone allows: the admission
 * zone is the only one that could legitimately need Node's module machinery, and it does not, so banning the
 * escape hatch everywhere keeps the allowlists honest.
 */
function imports(text: string): string[] {
  const found: string[] = [];
  const source = code(text);
  const pattern = /\b(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) found.push(specifier);
  }
  if (/\bcreateRequire\s*\(/.test(source)) found.push("createRequire:<dynamic>");
  return found;
}

test("only src/workflow/ defines tasks, and every task name is espec-prefixed", () => {
  const definitions = sources().filter((source) => /\bdefineTask\b/.test(source.text));
  assert.ok(definitions.length > 0, "the workflow zone should define tasks");
  for (const source of definitions) {
    assert.ok(
      isWorkflow(source),
      `${source.rel} defines a task; only src/workflow/ may (AGENTS.md ownership rule 3)`,
    );
  }

  const names: string[] = [];
  for (const source of definitions) {
    // A definition's `name` is the only `name:` literal in its file today; the guard reads every one.
    for (const match of source.text.matchAll(/\bname:\s*"([^"]+)"/g)) {
      const name = match[1];
      if (name !== undefined) names.push(name);
    }
  }
  assert.ok(names.length >= definitions.length, "every task definition should declare a name");
  for (const name of names) {
    assert.ok(name.startsWith("espec."), `task name ${JSON.stringify(name)} is not espec-prefixed`);
  }
});

/**
 * A task definition's migration contract: the version it stores and how an older checkpoint becomes that version.
 *
 * Every definition must declare both. A version above 1 is a promise to parked jobs that `migrate` converts them,
 * so the guard refuses the bare cast today's version-1 definitions use as an honest placeholder: bumping the
 * version without replacing the cast would silently reinterpret an old checkpoint as the new shape. The check is
 * a text proxy — it recognizes the exact `({ input: input as X, checkpoint: checkpoint as Y })` shape after
 * whitespace collapsing, and treats any other body as a real conversion. It does not prove the conversion is
 * correct; it only prevents the known lie.
 */
const BARE_CAST_MIGRATE =
  /^migrate: \(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>\s*\(\{\s*\1\s*:\s*\1\s+as\s+(?:unknown\s+as\s+)?[^,]+?,\s*\2\s*:\s*\2\s+as\s+[^,]+?,?\s*\}\)/;

test("every task declares a version and a migrate, and a bumped version converts instead of casting", () => {
  const definitions = sources().filter((source) => /\bdefineTask\b/.test(source.text));
  assert.ok(definitions.length > 0, "the workflow zone should define tasks");

  for (const source of definitions) {
    const version = /\bversion:\s*(\d+)/.exec(source.text);
    assert.ok(version !== null, `${source.rel} defines a task without a version (AGENTS.md, Making changes)`);
    assert.ok(/\bmigrate\s*:/.test(source.text), `${source.rel} defines a task without migrate`);
    const migrate = source.text.slice(source.text.indexOf("migrate:")).replace(/\s+/g, " ").trim();
    assert.ok(
      Number(version[1]) <= 1 || !BARE_CAST_MIGRATE.test(migrate),
      `${source.rel} declares version ${version[1]} but its migrate is still a bare cast; a bump must convert parked checkpoints (AGENTS.md, Making changes)`,
    );
  }
});

type DocFamilyRule = {
  /** Files that may call `tx.doc(Family, …)`: the writers plus the sanctioned in-commit reads. */
  txDoc: readonly string[];
  /** Files that may assign a field of a value received from `tx.doc(Family, …)` (the sole writers). */
  assign: readonly string[];
  /** Variable names the family's values are bound to; the text proxy for "a received document". */
  receivers: readonly string[];
};

/**
 * The doc families `src/state/` exports, discovered from their definitions so a new family cannot skip the rule.
 */
function docFamilies(): string[] {
  const found: string[] = [];
  for (const source of sources().filter(isState)) {
    for (const match of source.text.matchAll(/export const (\w+Doc)\s*=\s*defineDoc(?:Family)?\s*[<(]/g)) {
      const name = match[1];
      if (name !== undefined) found.push(name);
    }
  }
  return found.sort();
}

/**
 * AGENTS.md ownership rule 2 mapped onto the tree: who may materialize each family, and who may write its fields.
 * A `tx.doc(Family, …)` with a seed materializes and may write, so it is limited to the writer files plus the one
 * sanctioned in-commit read (`workflow/job.ts` reads PlanDoc inside the commit that freezes `approvedPlan`, so the
 * plan it freezes is the plan that commit saw). Reads outside a commit use `snapshot`/`read.snapshot`, which the
 * rule does not constrain. `receivers` names the values: `record` in the controller, `job` in the JobDoc writers,
 * `run` for a JobDoc phase-run written only by `phase-runs.ts`, and so on. This is a text proxy for "a received
 * document": an alias of one of these names can hide a write, which review must catch.
 */
const DOC_FAMILY_RULES: Record<string, DocFamilyRule> = {
  PlanDoc: {
    txDoc: ["composition/controller.ts", "workflow/job.ts"],
    assign: ["composition/controller.ts"],
    receivers: ["record", "plan"],
  },
  JobDoc: {
    txDoc: ["workflow/job.ts", "workflow/phase-runs.ts", "workflow/needs-human.ts"],
    assign: ["workflow/job.ts", "workflow/phase-runs.ts", "workflow/needs-human.ts"],
    receivers: ["job", "run"],
  },
  ProofDoc: {
    txDoc: ["workflow/prove.ts"],
    assign: ["workflow/prove.ts"],
    receivers: ["proof"],
  },
  SandboxDoc: {
    txDoc: ["workflow/red.ts", "workflow/green.ts"],
    assign: ["workflow/red.ts", "workflow/green.ts"],
    receivers: ["sandbox"],
  },
};

test("each doc family is materialized and written only by its sanctioned files", () => {
  const families = docFamilies();
  assert.deepEqual(
    Object.keys(DOC_FAMILY_RULES).sort(),
    families,
    "every doc family in src/state/ needs a writer rule here (AGENTS.md ownership rule 2)",
  );

  for (const source of sources()) {
    const text = code(source.text);
    for (const family of families) {
      const rule = DOC_FAMILY_RULES[family];
      assert.ok(rule !== undefined, `${family} has no writer rule`);

      if (new RegExp(`\\btx\\.doc\\(\\s*${family}\\b`).test(text)) {
        assert.ok(
          rule.txDoc.includes(source.rel),
          `${source.rel} materializes ${family} with tx.doc(); only ${rule.txDoc.join(", ")} may (AGENTS.md ownership rule 2)`,
        );
      }

      for (const receiver of rule.receivers) {
        if (!new RegExp(`\\b${receiver}\\.[A-Za-z_$][\\w$]*\\s*=(?!=)`).test(text)) continue;
        assert.ok(
          rule.assign.includes(source.rel),
          `${source.rel} assigns a field of a ${family} value (\`${receiver}.…\`); only ${rule.assign.join(", ")} may write it (AGENTS.md ownership rule 2)`,
        );
      }
    }
  }
});

test("only composition/ imports storage, takes the session lock, or opens a Harness", () => {
  for (const source of sources()) {
    if (isComposition(source)) continue;

    assert.ok(
      !source.text.includes("pi-durable/storage"),
      `${source.rel} imports pi-durable storage; only src/composition/ may (AGENTS.md zones)`,
    );
    assert.ok(
      !/\bHarness\s*\.\s*open\b/.test(source.text),
      `${source.rel} calls Harness.open; only src/composition/ may (AGENTS.md zones)`,
    );
    assert.ok(
      !/proper-lockfile|\blockfile\.lock\s*\(/.test(code(source.text)),
      `${source.rel} takes the session lock; only src/composition/ may own a session (AGENTS.md ownership rule 1)`,
    );
    for (const specifier of imports(source.text)) {
      assert.ok(
        !specifier.startsWith("@earendil-works/pi-durable/storage"),
        `${source.rel} imports ${specifier}; only src/composition/ may open storage`,
      );
    }
  }

  const admission = sources().filter(isComposition);
  assert.ok(
    admission.some((source) => /\bHarness\s*\.\s*open\b/.test(source.text)),
    "src/composition/ should open the Harness; that privilege exists to be exercised",
  );
  assert.ok(
    admission.some((source) => source.text.includes("pi-durable/storage")),
    "src/composition/ should open storage",
  );
  assert.ok(
    admission.some((source) => imports(source.text).includes("proper-lockfile")),
    "src/composition/ should take the session lock",
  );
});

test("only composition/controller.ts delivers signals", () => {
  // Ownership rule 1 plus D3: a signal delivery is the gate channel, so nothing else in src/ may write one.
  // Reading (`readSignal`) stays a task privilege; this proxy is the external delivery call.
  const DELIVERS = /\b(?:tx|harness)\.signal\s*\(/;
  const controller = "composition/controller.ts";

  for (const source of sources()) {
    if (source.rel === controller) continue;
    assert.ok(
      !DELIVERS.test(code(source.text)),
      `${source.rel} delivers a signal; only ${controller} may (AGENTS.md ownership rule 1, decision D3)`,
    );
  }
  assert.ok(
    sources().some((source) => source.rel === controller && DELIVERS.test(code(source.text))),
    `${controller} should deliver the gate signals it owns`,
  );
});

test("src/workflow/ imports only pi-durable, pi-schema, and sibling or barrel modules", () => {
  /** The only non-relative modules the workflow zone may import: the DSL, the schema seed, state, context. */
  const ALLOWED = new Set([
    "@earendil-works/pi-durable",
    "@earendil-works/pi-schema",
    "../state/index.ts",
    "../context/index.ts",
  ]);

  for (const source of sources().filter(isWorkflow)) {
    for (const specifier of imports(source.text)) {
      if (ALLOWED.has(specifier)) continue;
      if (specifier.startsWith(".")) {
        const target = resolve(source.path, "..", specifier);
        assert.ok(
          target.startsWith(WORKFLOW + sep),
          `${source.rel} imports ${specifier}, which leaves the workflow zone; modules meet through barrels`,
        );
        assert.ok(
          !/(^|\/)\.\.?\/state\//.test(specifier),
          `${source.rel} imports ${specifier}; state is reachable only through ../state/index.ts`,
        );
        continue;
      }
      assert.fail(
        `${source.rel} imports ${specifier}; the workflow zone may import only ${[...ALLOWED].join(", ")}`,
      );
    }
  }
});

/**
 * The prose lines of a source's top-level comment: the leading `//` run or the first block comment, stripped of
 * its markers. Returns `undefined` when the file does not open with a comment at all.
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

test("every src/ file opens with a top comment of at least two prose lines", () => {
  // The contract asks each file to say what it does, why it exists, and who depends on it — a one-liner cannot.
  // Two non-empty prose lines is the cheapest text proxy for that; review owns whether the prose is faithful.
  for (const source of sources()) {
    const prose = topCommentProse(source.text);
    assert.ok(
      prose !== undefined,
      `${source.rel} does not start with a top-level comment (first line: ${JSON.stringify(source.text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "")})`,
    );
    assert.ok(
      prose.length >= 2,
      `${source.rel} has a one-line top comment; state what it does, why it exists, and who depends on it (AGENTS.md, Files)`,
    );
  }
});

test("no src/ file exceeds 500 lines", () => {
  for (const source of sources()) {
    const lines = source.text.split(/\r?\n/).length;
    assert.ok(lines <= 500, `${source.rel} has ${lines} lines; the ceiling is 500 (AGENTS.md, Files)`);
  }
});

test("no src/ file carries a second heading-level marker", () => {
  // Proxy for "one file = one intent": a markdown-style heading inside a comment line may appear at most
  // once. `#` through `######` all count, because `##` is the common way a second intent announces itself.
  // It reads headings, not prose, so it cannot see a file that grew a second intent told in paragraphs;
  // review still owns that judgement. Repeating one heading count was chosen over counting column-0 doc
  // comments because the vocabulary files document each exported token that way.
  for (const source of sources()) {
    const headings = source.text
      .split(/\r?\n/)
      .filter((line) => /^\s*(?:\*|\/\/)?\s*#{1,6}\s+\S/.test(line));
    assert.ok(
      headings.length <= 1,
      `${source.rel} has ${headings.length} heading-level markers; split it into one intent per file`,
    );
  }
});

/**
 * A source's code with whole-line comments removed: a guard that looks for a call must not fire on prose about it.
 * Block comments are only dropped when they start a line, which is how `src/` writes them; inline trailing comments
 * are left in place so their code stays visible.
 */
function code(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line))
    .join("\n");
}

test("only src/context/ defines tools, extensions, and prompt sections", () => {
  // Ownership rule 4: the agent shape is one zone. The proxy is the definition DSL: a tool, an extension, a
  // section, or a wrapper built anywhere else would give the workflow or the composition root its own
  // capabilities, which is exactly what the zone boundary forbids.
  const DEFINES_AGENT_SHAPE = /\b(?:defineTool|defineExtension|wrapTool|wrapSection)\s*\(|\bsection\s*\(\s*["'`]/;

  for (const source of sources()) {
    if (isContext(source)) continue;
    assert.ok(
      !DEFINES_AGENT_SHAPE.test(code(source.text)),
      `${source.rel} defines a tool, extension, section, or wrap; only src/context/ may (AGENTS.md ownership rule 4)`,
    );
  }
  assert.ok(
    sources().some((source) => isContext(source) && DEFINES_AGENT_SHAPE.test(code(source.text))),
    "the context zone should define the agent shape it owns",
  );
});

test("only src/workflow/checks/ and its one sanctioned effect run commands through the task environment", () => {
  // Ownership rule 3 plus decision D6: verification commands run in evidence checks and nowhere else. The proxy
  // is `runtime.env(`, the only way a task reaches a sandbox; a tool reaches it as `api.env`, which is a capability,
  // not evidence — that is how `context/run-tests.ts` runs the plan's declared capture command, the other sanctioned
  // exception in rule 3, and why it needs no exemption here. `workflow/promote.ts` is the one non-check effect, and
  // only because its git command is memo-keyed against replay: the amendment is recorded in AGENTS.md rule 3.
  const EXTERNAL_EFFECT = "workflow/promote.ts";
  const mayRunCommands = (source: Source): boolean => isChecks(source) || source.rel === EXTERNAL_EFFECT;

  for (const source of sources()) {
    if (mayRunCommands(source)) continue;
    assert.ok(
      !code(source.text).includes("runtime.env("),
      `${source.rel} calls runtime.env(); only src/workflow/checks/ runs external verification commands, and only ${EXTERNAL_EFFECT} runs the sanctioned promotion effect (AGENTS.md ownership rule 3)`,
    );
  }
  assert.ok(
    sources().some((source) => isChecks(source) && code(source.text).includes("runtime.env(")),
    "an evidence check should resolve its environment through runtime.env()",
  );
  assert.ok(
    sources().some((source) => source.rel === EXTERNAL_EFFECT && code(source.text).includes("runtime.env(")),
    `${EXTERNAL_EFFECT} should resolve the worktree environment its one effect runs in`,
  );
});

test("src/composition/ imports only pi-durable, pi-schema, the lock, and zone barrels", () => {
  // The admission zone is the top of the graph: the engine (any subpath), the schema it validates plans with,
  // the session lock, and the lower zones' barrels. Node builtins are ambient host modules, not zone imports.
  const BARE = /^(?:@earendil-works\/pi-durable(?:\/.*)?|@earendil-works\/pi-schema|proper-lockfile|node:.*)$/;
  const BARRELS = new Set([
    resolve(SRC, "state/index.ts"),
    resolve(SRC, "workflow/index.ts"),
    resolve(SRC, "context/index.ts"),
    // The projection zone's boundary: composition implements the source the UI renders from (AGENTS.md zones).
    resolve(SRC, "ui/index.ts"),
  ]);

  for (const source of sources().filter(isComposition)) {
    for (const specifier of imports(source.text)) {
      if (BARE.test(specifier)) continue;
      if (specifier.startsWith(".")) {
        const target = resolve(source.path, "..", specifier);
        assert.ok(
          target.startsWith(COMPOSITION + sep) || BARRELS.has(target),
          `${source.rel} imports ${specifier}; composition meets other zones only through their barrels`,
        );
        continue;
      }
      assert.fail(
        `${source.rel} imports ${specifier}; the composition zone may import only pi-durable, pi-schema, proper-lockfile, and zone barrels`,
      );
    }
  }
});

test("src/ui/ imports only the state and composition barrels and its own files", () => {
  // Projection rule (AGENTS.md zones, ownership rule 7): a UI is watches and rendering. It may read the typed
  // vocabulary and the composition boundary types, and it may import its own files, but it may not reach the engine,
  // a Node builtin, or another zone directly — and only composition may implement the source it reads.
  const UI = join(SRC, "ui");
  const BARRELS = new Set([resolve(SRC, "state/index.ts"), resolve(SRC, "composition/index.ts")]);

  const projection = sources().filter(isUi);
  assert.ok(projection.length > 0, "the projection zone should exist");

  for (const source of projection) {
    for (const specifier of imports(source.text)) {
      if (specifier.startsWith(".")) {
        const target = resolve(source.path, "..", specifier);
        assert.ok(
          target.startsWith(UI + sep) || BARRELS.has(target),
          `${source.rel} imports ${specifier}; src/ui/ may import only its own files and the state/composition barrels`,
        );
        continue;
      }
      assert.fail(
        `${source.rel} imports ${specifier}; src/ui/ may import only ../state/index.ts, ../composition/index.ts, and its own files (no engine, no node:, no other zone)`,
      );
    }
  }
});

test("src/context/ imports only pi-durable, pi-schema, and the state barrel", () => {
  /** The only non-relative modules the agent-shape zone may import: the DSL (tools included) and the schema. */
  const ALLOWED = new Set([
    "@earendil-works/pi-durable",
    "@earendil-works/pi-durable/tools",
    "@earendil-works/pi-schema",
    "../state/index.ts",
  ]);

  for (const source of sources().filter(isContext)) {
    for (const specifier of imports(source.text)) {
      if (ALLOWED.has(specifier)) continue;
      if (specifier.startsWith(".")) {
        const target = resolve(source.path, "..", specifier);
        assert.ok(
          target.startsWith(CONTEXT + sep),
          `${source.rel} imports ${specifier}, which leaves the context zone; modules meet through barrels`,
        );
        assert.ok(
          !/(^|\/)\.\.?\/state\//.test(specifier),
          `${source.rel} imports ${specifier}; state is reachable only through ../state/index.ts`,
        );
        continue;
      }
      assert.fail(
        `${source.rel} imports ${specifier}; the context zone may import only ${[...ALLOWED].join(", ")}`,
      );
    }
  }
});

test("src/state/ imports only pi-durable, pi-schema, and its own files", () => {
  // The vocabulary zone is the bottom of the graph: it may speak the durable DSL and the pi-schema it validates
  // with, and it may split itself across files and re-export them from its barrel. It may not reach any other
  // zone, the engine's storage, or a Node builtin — the typed truth has no ambient dependencies.
  const ALLOWED = new Set(["@earendil-works/pi-durable", "@earendil-works/pi-schema"]);

  const vocabulary = sources().filter(isState);
  assert.ok(vocabulary.length > 0, "the vocabulary zone should exist");

  for (const source of vocabulary) {
    for (const specifier of imports(source.text)) {
      if (ALLOWED.has(specifier)) continue;
      if (specifier.startsWith(".")) {
        const target = resolve(source.path, "..", specifier);
        assert.ok(
          target.startsWith(STATE + sep),
          `${source.rel} imports ${specifier}, which leaves the state zone; the vocabulary depends on nothing above it`,
        );
        continue;
      }
      assert.fail(
        `${source.rel} imports ${specifier}; src/state/ may import only ${[...ALLOWED].join(", ")} and its own files`,
      );
    }
  }
});
