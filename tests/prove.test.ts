/**
 * PROVE (MVP.md §8, dependency rule 4 of §11): the host-controlled procedure
 * materializes the candidate fresh, overlays the approved spec bytes from
 * `specCommitOid`, runs `checks.prove` stopping at the first non-zero exit, then
 * verifies the specs. The verdict is `passed` only when both halves hold, and a
 * failed verdict carries exactly one reason line. `writeProof` is the only write
 * path and persists into the session doc family keyed by `jobId` (§3).
 *
 * Everything runs against real temporary repositories and real child processes;
 * no model, no network, no Git raw-command reimplementation in the test.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import type { ProveInput } from "../src/operations/prove.ts";
import { runProve, writeProof } from "../src/operations/prove.ts";
import { openStore } from "../src/runtime/store.ts";
import { tempProject } from "./helpers/project.ts";
import { git, initGitProject, NODE } from "./helpers/workflow.ts";

interface ProveFixture {
  readonly projectDir: string;
  readonly baselineOid: string;
  readonly specCommitOid: string;
  readonly candidateOid: string;
  readonly workDir: string;
  readonly logDir: string;
}

function write(dir: string, path: string, content: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
}

/** Stage everything and commit; returns the new commit OID. */
function commitAll(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

/**
 * baseline `spec/example.md` = "baseline spec" → approved commit changing it to
 * "approved spec" → candidate commit from the baseline that adds `src/impl.ts`
 * and leaves `spec/` untouched.
 */
function fixture(t: TestContext): ProveFixture {
  const project = initGitProject(t);

  write(project.dir, "spec/example.md", "approved spec\n");
  const specCommitOid = commitAll(project.dir, "approved specs");

  git(project.dir, ["reset", "--hard", project.baselineOid]);
  write(project.dir, "src/impl.ts", "export const impl = 1;\n");
  const candidateOid = commitAll(project.dir, "candidate");

  return {
    projectDir: project.dir,
    baselineOid: project.baselineOid,
    specCommitOid,
    candidateOid,
    workDir: join(project.dir, ".espec", "work", "job-1", "prove-1"),
    logDir: join(project.dir, ".espec", "logs", "proof-1"),
  };
}

function input(fixture: ProveFixture, overrides: Partial<ProveInput> = {}): ProveInput {
  return {
    projectDir: fixture.projectDir,
    jobId: "job-1",
    proofId: "proof-1",
    workDir: fixture.workDir,
    logDir: fixture.logDir,
    candidateOid: fixture.candidateOid,
    specCommitOid: fixture.specCommitOid,
    baselineOid: fixture.baselineOid,
    specPaths: ["spec/"],
    checks: [[NODE, "-e", "process.exit(0)"]],
    ...overrides,
  };
}

/** Relative path → file contents for every file under `dir`. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    files[relative(dir, full)] = readFileSync(full, "utf8");
  }
  return files;
}

test("a passing run records one check per argv with its log on disk", async (t) => {
  const repo = fixture(t);
  const argvs = [
    [NODE, "-e", "process.exit(0)"],
    [NODE, "-e", "console.log('second check')"],
  ];

  const result = await runProve(input(repo, { checks: argvs }));

  assert.equal(result.proof.verdict, "passed");
  assert.equal(result.reason, undefined, "a passed proof has no reason");
  assert.equal(result.proof.proofId, "proof-1");
  assert.equal(result.proof.jobId, "job-1");
  assert.equal(result.proof.candidateOid, repo.candidateOid);
  assert.equal(result.proof.specCommitOid, repo.specCommitOid);
  assert.equal(result.proof.baselineOid, repo.baselineOid);
  assert.deepEqual(
    result.proof.checks.map((check) => ({ argv: check.argv, exitCode: check.exitCode })),
    argvs.map((argv) => ({ argv, exitCode: 0 })),
  );
  assert.deepEqual(
    result.proof.checks.map((check) => check.logPath),
    [join(repo.logDir, "check-1.log"), join(repo.logDir, "check-2.log")],
  );
  for (const check of result.proof.checks) {
    assert.ok(existsSync(check.logPath), `${check.logPath} exists`);
  }
});

test("the PROVE dir holds the approved spec plus the candidate code", async (t) => {
  const repo = fixture(t);

  const result = await runProve(input(repo));

  assert.equal(result.proof.verdict, "passed");
  // Overlay source is specCommitOid, so the approved bytes win over the baseline.
  assert.equal(readFileSync(join(repo.workDir, "spec", "example.md"), "utf8"), "approved spec\n");
  // The candidate's own files survive the overlay.
  assert.equal(readFileSync(join(repo.workDir, "src", "impl.ts"), "utf8"), "export const impl = 1;\n");
});

test("checks.prove stops at the first non-zero exit and names it in one reason line", async (t) => {
  const repo = fixture(t);
  const failing = [NODE, "-e", "process.exit(1)"];

  const result = await runProve(
    input(repo, { checks: [failing, [NODE, "-e", "process.exit(0)"]] }),
  );

  assert.equal(result.proof.verdict, "failed");
  assert.equal(result.proof.checks.length, 1, "no check after the first failure runs");
  assert.equal(result.proof.checks[0]?.exitCode, 1);
  assert.equal(result.reason, `checks.prove failed: ${failing.join(" ")} (exit 1)`);
  assert.ok(!(result.reason ?? "").includes("\n"), "the reason is one line");
  assert.ok(existsSync(join(repo.logDir, "check-1.log")), "the failing check keeps its log");
  assert.ok(!existsSync(join(repo.logDir, "check-2.log")), "the skipped check writes no log");
});

test("a spec mutated mid-run is SPEC_MISMATCH and a failed verdict, not a throw", async (t) => {
  const repo = fixture(t);
  const mutate = [
    NODE,
    "-e",
    "require('node:fs').appendFileSync('spec/example.md', 'mutated in a check\\n')",
  ];

  const result = await runProve(input(repo, { checks: [mutate] }));

  assert.equal(result.proof.verdict, "failed");
  assert.equal(result.proof.checks[0]?.exitCode, 0, "the check itself succeeded");
  assert.ok(result.reason?.startsWith("SPEC_MISMATCH"), `reason was ${String(result.reason)}`);
  assert.ok(!(result.reason ?? "").includes("\n"), "the reason is one line");
  assert.equal(
    readFileSync(join(repo.workDir, "spec", "example.md"), "utf8"),
    "approved spec\nmutated in a check\n",
  );
});

test("runProve is idempotent and a fresh materialize drops stale files", async (t) => {
  const repo = fixture(t);
  const proveInput = input(repo);

  const first = await runProve(proveInput);
  const firstContents = snapshot(repo.workDir);
  write(repo.workDir, "stale.txt", "left behind by an earlier run\n");

  const second = await runProve(proveInput);

  assert.deepEqual(second.proof, first.proof);
  assert.deepEqual(snapshot(repo.workDir), firstContents);
  assert.ok(!existsSync(join(repo.workDir, "stale.txt")), "the stale file is gone");
});

test("writeProof persists into the session doc family keyed by jobId", async (t) => {
  const repo = fixture(t);
  const { proof } = await runProve(input(repo));

  const store = await openStore({ projectDir: repo.projectDir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });

  const root = await store.harness.root(BACKGROUND_CONTEXT);
  await root.commit(async (tx) => {
    await writeProof(tx, proof);
  }, BACKGROUND_CONTEXT);

  assert.deepEqual(await store.getProof(proof.jobId), proof);
  assert.equal(await store.getProof("job-unknown"), undefined);
});
