/**
 * Git helpers against real temporary repositories (MVP.md §7): materialize,
 * capture, retention refs, restrictTo and OID reproducibility.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { EspecError } from "../src/domain/errors.ts";
import { capture } from "../src/git/capture.ts";
import type { CaptureSpec } from "../src/git/capture.ts";
import { changedPaths, materialize } from "../src/git/materialize.ts";
import { tempProject } from "./helpers/project.ts";

/** Fixed fixture dates so baseline commits are byte-identical across repos. */
const FIXED_DATE = "2024-01-01T00:00:00Z";

/** Hermetic fixture environment: no ambient identity, no ambient config. */
const FIXTURE_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@localhost",
  GIT_AUTHOR_DATE: FIXED_DATE,
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@localhost",
  GIT_COMMITTER_DATE: FIXED_DATE,
};

interface Repo {
  readonly dir: string;
  readonly baseline: string;
}

function git(dir: string, args: readonly string[], input?: string): string {
  return execFileSync("git", [...args], {
    cwd: dir,
    encoding: "utf8",
    env: FIXTURE_ENV,
    input,
  }).trim();
}

/** Initialize a repo with one baseline commit and return its OID. */
function makeRepo(t: TestContext): Repo {
  const dir = tempProject(t);
  git(dir, ["init", "-q", "-b", "main"]);
  mkdirSync(join(dir, "spec"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "spec", "feature.md"), "# feature\n");
  writeFileSync(join(dir, "src", "app.ts"), "export const value = 1;\n");
  writeFileSync(join(dir, "README.md"), "# demo\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "baseline"]);
  return { dir, baseline: git(dir, ["rev-parse", "HEAD"]) };
}

/** Stage dirs live under `.espec/` in the project, exactly like the workflow's. */
function stageDir(repo: Repo, name = "task-1"): string {
  return join(repo.dir, ".espec", "work", name);
}

async function stageFrom(repo: Repo, minus?: string[], name = "task-1"): Promise<string> {
  const stage = stageDir(repo, name);
  await materialize(repo.baseline, stage, { repo: repo.dir, minus });
  return stage;
}

function spec(baseline: string, taskId = "101", captureAt = FIXED_DATE): CaptureSpec {
  return { baselineOid: baseline, taskId, captureAt, message: "espec: red capture" };
}

function filesUnder(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((path) => statSync(join(dir, path)).isFile())
    .sort();
}

function treeFiles(dir: string, oid: string): string[] {
  const out = git(dir, ["ls-tree", "-r", "--name-only", oid]);
  return out.length === 0 ? [] : out.split("\n").sort();
}

function commitObjects(dir: string): number {
  const out = execFileSync("git", ["cat-file", "--batch-all-objects", "--batch-check=%(objecttype)"], {
    cwd: dir,
    encoding: "utf8",
    env: FIXTURE_ENV,
  });
  return out.split("\n").filter((type) => type === "commit").length;
}

function retentionRefs(dir: string): string[] {
  const out = git(dir, ["for-each-ref", "--format=%(refname)", "refs/espec"]);
  return out.length === 0 ? [] : out.split("\n");
}

function isCaptureFailed(error: unknown): boolean {
  return error instanceof EspecError && error.code === "CAPTURE_FAILED";
}

test("materialize extracts the commit tree with no .git in the stage dir", async (t) => {
  const repo = makeRepo(t);
  const stage = stageDir(repo);
  assert.equal(existsSync(stage), false, "stage dir must not exist before materialize");

  await materialize(repo.baseline, stage, { repo: repo.dir });

  // Reference tree produced by `git archive` piped into tar by the test itself.
  const expected = tempProject(t);
  const archive = execFileSync("git", ["archive", "--format=tar", repo.baseline], {
    cwd: repo.dir,
    env: FIXTURE_ENV,
    maxBuffer: 32 * 1024 * 1024,
  });
  execFileSync("tar", ["-x", "-C", expected], { input: archive });

  assert.deepEqual(filesUnder(stage), filesUnder(expected));
  for (const path of filesUnder(expected)) {
    assert.equal(readFileSync(join(stage, path), "utf8"), readFileSync(join(expected, path), "utf8"), path);
  }
  assert.deepEqual(filesUnder(stage), ["README.md", "spec/feature.md", "src/app.ts"]);
  assert.equal(existsSync(join(stage, ".git")), false, "materialize must not create .git");
});

test("materialize minus removes file entries and directory entries", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo, ["spec/", "README.md"]);

  assert.deepEqual(filesUnder(stage), ["src/app.ts"]);
  assert.equal(existsSync(join(stage, "spec")), false, "minus directory is removed");
  assert.equal(existsSync(join(stage, "README.md")), false, "minus file is removed");
});

test("materialize creates a missing target directory, even outside the repo", async (t) => {
  const repo = makeRepo(t);
  const target = join(tempProject(t), "deep", "nested", "stage");

  await materialize(repo.baseline, target, { repo: repo.dir });

  assert.deepEqual(filesUnder(target), ["README.md", "spec/feature.md", "src/app.ts"]);
});

test("materialize archives the named repo even when ambient GIT_* point elsewhere", async (t) => {
  const repo = makeRepo(t);
  const decoy = makeRepo(t);
  writeFileSync(join(decoy.dir, "README.md"), "# decoy\n");
  git(decoy.dir, ["add", "-A"]);
  git(decoy.dir, ["commit", "-q", "-m", "decoy"]);

  // A hostile environment redirecting git at the decoy repository. The decoy
  // does not even contain the baseline commit, so a leaking spawn would fail.
  const hostile: Record<string, string> = {
    GIT_DIR: join(decoy.dir, ".git"),
    GIT_WORK_TREE: decoy.dir,
    GIT_INDEX_FILE: join(decoy.dir, ".git", "index"),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.worktree",
    GIT_CONFIG_VALUE_0: decoy.dir,
  };
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(hostile)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const stage = stageDir(repo, "hostile-env");
  await materialize(repo.baseline, stage, { repo: repo.dir });

  assert.deepEqual(filesUnder(stage), ["README.md", "spec/feature.md", "src/app.ts"]);
  assert.equal(readFileSync(join(stage, "README.md"), "utf8"), "# demo\n", "the named repo's bytes win");
});

test("capture commits the stage dir onto the baseline and writes the retention ref", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  writeFileSync(join(stage, "spec", "feature.md"), "# feature\nmore\n");
  const repoIndexBefore = readFileSync(join(repo.dir, ".git", "index"));

  const result = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });

  assert.deepEqual(readFileSync(join(repo.dir, ".git", "index")), repoIndexBefore, "the repo index is untouched");

  assert.match(result.oid, /^[0-9a-f]{40,64}$/);
  assert.deepEqual(result.changed, ["spec/feature.md"]);
  assert.equal(git(repo.dir, ["rev-parse", "refs/espec/101"]), result.oid);
  assert.equal(git(repo.dir, ["rev-parse", `${result.oid}^`]), repo.baseline, "parent is the baseline");
  assert.equal(existsSync(join(stage, ".git")), false, "capture must not create .git in the stage dir");
  assert.match(git(repo.dir, ["cat-file", "-p", result.oid]), /^espec: red capture$/m);
  assert.deepEqual(treeFiles(repo.dir, result.oid), ["README.md", "spec/feature.md", "src/app.ts"]);
});

test("capture fails CAPTURE_FAILED outside restrictTo with no commit and no ref", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  writeFileSync(join(stage, "src", "app.ts"), "export const value = 2;\n");
  const commitsBefore = commitObjects(repo.dir);

  await assert.rejects(
    () => capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir }),
    (error: unknown) => {
      assert.ok(isCaptureFailed(error), `expected CAPTURE_FAILED, got ${String(error)}`);
      assert.match((error as EspecError).message, /src\/app\.ts/);
      return true;
    },
  );

  assert.equal(commitObjects(repo.dir), commitsBefore, "no commit object is created");
  assert.deepEqual(retentionRefs(repo.dir), [], "no retention ref is written");
  assert.equal(git(repo.dir, ["rev-parse", "HEAD"]), repo.baseline, "baseline is untouched");
});

test("capture is reproducible and rewrites a missing retention ref", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  writeFileSync(join(stage, "spec", "feature.md"), "# feature\nmore\n");

  const first = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });
  const second = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });
  assert.equal(second.oid, first.oid, "identical tree/parent/message/date yields the same OID");
  assert.deepEqual(second.changed, first.changed);

  // Crash window: object created, ref lost. Recovery recomputes and rewrites it.
  git(repo.dir, ["update-ref", "-d", "refs/espec/101"]);
  assert.deepEqual(retentionRefs(repo.dir), []);
  const recovered = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });
  assert.equal(recovered.oid, first.oid);
  assert.equal(git(repo.dir, ["rev-parse", "refs/espec/101"]), first.oid);
});

test("capture refuses a non-numeric task id before creating any object or ref", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  const commitsBefore = commitObjects(repo.dir);

  await assert.rejects(
    () => capture(stage, spec(repo.baseline, "task-1"), { restrictTo: ["spec/"], repo: repo.dir }),
    (error: unknown) => {
      assert.ok(isCaptureFailed(error), `expected CAPTURE_FAILED, got ${String(error)}`);
      assert.match((error as EspecError).message, /task id must be numeric/);
      return true;
    },
  );

  assert.equal(commitObjects(repo.dir), commitsBefore, "no commit object is created");
  assert.deepEqual(retentionRefs(repo.dir), [], "no retention ref is written");
});

test("a different captureAt yields a different OID", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  writeFileSync(join(stage, "spec", "feature.md"), "# feature\nmore\n");

  const first = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });
  const later = await capture(stage, spec(repo.baseline, "101", "2024-01-02T00:00:00Z"), {
    restrictTo: ["spec/"],
    repo: repo.dir,
  });

  assert.notEqual(later.oid, first.oid, "the captureAt is part of the OID");
});

test("ambient GIT_* identity and dates do not change the captured OID", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  writeFileSync(join(stage, "spec", "feature.md"), "# feature\nmore\n");

  const clean = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });

  const injected = {
    GIT_AUTHOR_NAME: "ambient-person",
    GIT_AUTHOR_EMAIL: "ambient@example.com",
    GIT_AUTHOR_DATE: "1999-12-31T23:59:59Z",
    GIT_COMMITTER_NAME: "ambient-person",
    GIT_COMMITTER_EMAIL: "ambient@example.com",
    GIT_COMMITTER_DATE: "1999-12-31T23:59:59Z",
  };
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(injected)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const ambient = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });

  assert.equal(ambient.oid, clean.oid, "ambient GIT_* vars must be stripped");
});

test("capture works on a stage dir outside the repository", async (t) => {
  const repo = makeRepo(t);
  const stage = join(tempProject(t), "stage");
  await materialize(repo.baseline, stage, { repo: repo.dir });
  writeFileSync(join(stage, "spec", "feature.md"), "# feature\nmore\n");

  const result = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });

  assert.deepEqual(result.changed, ["spec/feature.md"], "tree paths are stage-relative");
  assert.equal(git(repo.dir, ["rev-parse", "refs/espec/101"]), result.oid);
  assert.deepEqual(treeFiles(repo.dir, result.oid), ["README.md", "spec/feature.md", "src/app.ts"]);
});

test("capture skips .git, .espec and node_modules at any depth", async (t) => {
  const repo = makeRepo(t);
  const stage = await stageFrom(repo);
  writeFileSync(join(stage, "spec", "feature.md"), "# feature\nmore\n");

  const skipped = [
    ".git/HEAD",
    ".espec/logs/check-1.log",
    "node_modules/dep/index.js",
    "src/node_modules/dep/index.js",
    "src/.espec/state.tmp",
    "deep/deeper/node_modules/dep/index.js",
  ];
  for (const path of skipped) {
    mkdirSync(join(stage, path, ".."), { recursive: true });
    writeFileSync(join(stage, path), "skip me\n");
  }

  const result = await capture(stage, spec(repo.baseline), { restrictTo: ["spec/"], repo: repo.dir });

  assert.deepEqual(result.changed, ["spec/feature.md"], "skipped content never appears in the diff");
  assert.deepEqual(treeFiles(repo.dir, result.oid), ["README.md", "spec/feature.md", "src/app.ts"]);
  for (const path of treeFiles(repo.dir, result.oid)) {
    assert.doesNotMatch(path, /(^|\/)(\.git|\.espec|node_modules)(\/|$)/, `${path} must not be captured`);
  }
});

test("changedPaths lists added, modified and deleted files in git order", async (t) => {
  const repo = makeRepo(t);
  writeFileSync(join(repo.dir, "README.md"), "# demo\nchanged\n");
  writeFileSync(join(repo.dir, "notes.md"), "added\n");
  writeFileSync(join(repo.dir, "src", "new.ts"), "export const extra = 1;\n");
  git(repo.dir, ["rm", "-q", "src/app.ts"]);
  git(repo.dir, ["add", "-A"]);
  git(repo.dir, ["commit", "-q", "-m", "second"]);
  const second = git(repo.dir, ["rev-parse", "HEAD"]);

  assert.deepEqual(await changedPaths(repo.baseline, second, { repo: repo.dir }), [
    "README.md",
    "notes.md",
    "src/app.ts",
    "src/new.ts",
  ]);
});

test("changedPaths returns an empty list for identical OIDs", async (t) => {
  const repo = makeRepo(t);

  assert.deepEqual(await changedPaths(repo.baseline, repo.baseline, { repo: repo.dir }), []);
});

test("changedPaths keeps a file name containing a newline intact (NUL-separated)", async (t) => {
  const repo = makeRepo(t);
  writeFileSync(join(repo.dir, "line\nbreak.txt"), "weird name\n");
  git(repo.dir, ["add", "-A"]);
  git(repo.dir, ["commit", "-q", "-m", "newline name"]);
  const second = git(repo.dir, ["rev-parse", "HEAD"]);

  assert.deepEqual(await changedPaths(repo.baseline, second, { repo: repo.dir }), ["line\nbreak.txt"]);
});

test("changedPaths refuses a non-OID operand instead of letting git parse it as an option", async (t) => {
  const repo = makeRepo(t);

  await assert.rejects(
    () => changedPaths("--output=/tmp/espec-injected", repo.baseline, { repo: repo.dir }),
    (error: unknown) => {
      assert.ok(error instanceof EspecError, `expected EspecError, got ${String(error)}`);
      assert.equal(error.code, "NOT_FOUND");
      assert.match(error.message, /is not a full object id/);
      return true;
    },
  );
});

test("changedPaths fails NOT_FOUND with git's stderr for an unknown OID", async (t) => {
  const repo = makeRepo(t);
  const missing = "f".repeat(40);

  await assert.rejects(
    () => changedPaths(missing, repo.baseline, { repo: repo.dir }),
    (error: unknown) => {
      assert.ok(error instanceof EspecError, `expected EspecError, got ${String(error)}`);
      assert.equal(error.code, "NOT_FOUND");
      assert.match(error.message, /bad object f{40}/);
      return true;
    },
  );
});
