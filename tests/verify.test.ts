/**
 * PROVE's spec mechanics against real temporary repositories (MVP.md §7, §8):
 * `verifySpecs` compares the approved spec commit with the PROVE dir, and
 * `overlay` replaces spec content from that commit without touching candidate
 * files outside `specPaths`.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { EspecError } from "../src/domain/errors.ts";
import { materialize, overlay } from "../src/git/materialize.ts";
import { verifySpecs } from "../src/git/verify.ts";
import { tempProject } from "./helpers/project.ts";
import { git, initGitProject } from "./helpers/workflow.ts";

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

function isSpecMismatch(error: unknown): boolean {
  return error instanceof EspecError && error.code === "SPEC_MISMATCH";
}

function oneLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  assert.equal(message.split("\n").length, 1, "the mismatch message is one line");
  return message;
}

/** Commit two approved spec files in `dir`; returns the commit OID. */
function approvedSpecs(dir: string): string {
  write(dir, "spec/example.md", "approved spec\n");
  write(dir, "spec/nested/extra.md", "nested approved spec\n");
  return commitAll(dir, "approved specs");
}

test("verifySpecs passes when the dir matches the approved commit", async (t) => {
  const project = initGitProject(t);
  write(project.dir, "spec/example.md", "approved spec\n");
  const specCommitOid = commitAll(project.dir, "approved specs");
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });

  await verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir });

  assert.equal(readFileSync(join(dir, "spec", "example.md"), "utf8"), "approved spec\n");
});

test("a mutated spec file is SPEC_MISMATCH", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  write(dir, "spec/example.md", "approved spec, edited by the candidate\n");

  await assert.rejects(
    () => verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir }),
    (error: unknown) => {
      assert.ok(isSpecMismatch(error), `expected SPEC_MISMATCH, got ${String(error)}`);
      assert.match(oneLine(error), /spec\/example\.md/);
      return true;
    },
  );
});

test("a spec file deleted from the dir is SPEC_MISMATCH", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  rmSync(join(dir, "spec", "nested", "extra.md"));

  await assert.rejects(
    () => verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir }),
    (error: unknown) => {
      assert.ok(isSpecMismatch(error), `expected SPEC_MISMATCH, got ${String(error)}`);
      assert.match(oneLine(error), /removed "spec\/nested\/extra\.md"/);
      return true;
    },
  );
});

test("an extra file on disk under specPaths is SPEC_MISMATCH", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  write(dir, "spec/unapproved.md", "not in the approved commit\n");

  await assert.rejects(
    () => verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir }),
    (error: unknown) => {
      assert.ok(isSpecMismatch(error), `expected SPEC_MISMATCH, got ${String(error)}`);
      assert.match(oneLine(error), /added "spec\/unapproved\.md"/);
      return true;
    },
  );
});

test("a non-spec file change is ignored: only specPaths are verified", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  write(dir, "README.md", "# changed by the candidate\n");
  write(dir, "src/app.ts", "export const value = 2;\n");

  await verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir });

  assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "# changed by the candidate\n");
});

test("overlay replaces an approved spec file and leaves non-spec files untouched", async (t) => {
  const project = initGitProject(t);
  write(project.dir, "spec/example.md", "candidate spec\n");
  const candidateOid = commitAll(project.dir, "candidate");
  write(project.dir, "spec/example.md", "approved spec\n");
  write(project.dir, "README.md", "# approved branch\n");
  const specCommitOid = commitAll(project.dir, "approved specs");

  const dir = join(tempProject(t), "prove");
  await materialize(candidateOid, dir, { repo: project.dir });
  assert.equal(readFileSync(join(dir, "spec", "example.md"), "utf8"), "candidate spec\n");

  await overlay(specCommitOid, dir, ["spec/"], { repo: project.dir });

  assert.equal(readFileSync(join(dir, "spec", "example.md"), "utf8"), "approved spec\n");
  assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "# workflow fixture\n", "candidate README wins");

  await verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir });
});

test("overlay adds a spec file the candidate dir did not have", async (t) => {
  const project = initGitProject(t);
  write(project.dir, "README.md", "# candidate\n");
  const candidateOid = commitAll(project.dir, "candidate");
  write(project.dir, "spec/added.md", "spec added after the candidate\n");
  const specCommitOid = commitAll(project.dir, "approved specs");

  const dir = join(tempProject(t), "prove");
  await materialize(candidateOid, dir, { repo: project.dir });
  assert.equal(existsSync(join(dir, "spec", "added.md")), false, "candidate never had the file");

  await overlay(specCommitOid, dir, ["spec/"], { repo: project.dir });

  assert.equal(readFileSync(join(dir, "spec", "added.md"), "utf8"), "spec added after the candidate\n");
  await verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir });
});

test("a symlink under a spec path is SPEC_MISMATCH, even when it reads like the approved bytes", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  // The target holds the approved content: following the link would pass, so the
  // walk must report the link itself instead of hashing through it.
  symlinkSync(join(dir, "spec", "example.md"), join(dir, "spec", "link.md"));

  await assert.rejects(
    () => verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir }),
    (error: unknown) => {
      assert.ok(isSpecMismatch(error), `expected SPEC_MISMATCH, got ${String(error)}`);
      assert.match(oneLine(error), /spec path is a symlink: "spec\/link\.md"/);
      return true;
    },
  );
});

test("a symlink replacing an approved spec file is SPEC_MISMATCH, not a silent match", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  const target = join(dir, "spec", "nested", "extra.md");
  rmSync(join(dir, "spec", "example.md"));
  symlinkSync(target, join(dir, "spec", "example.md"));

  await assert.rejects(
    () => verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir }),
    (error: unknown) => {
      assert.ok(isSpecMismatch(error), `expected SPEC_MISMATCH, got ${String(error)}`);
      assert.match(oneLine(error), /spec path is a symlink: "spec\/example\.md"/);
      return true;
    },
  );
});

test("a symlink cycle under specPaths is SPEC_MISMATCH, not unbounded recursion", async (t) => {
  const project = initGitProject(t);
  const specCommitOid = approvedSpecs(project.dir);
  const dir = join(tempProject(t), "prove");
  await materialize(specCommitOid, dir, { repo: project.dir });
  // spec/loop -> .. resolves to the PROVE dir, so following it would loop forever.
  symlinkSync("..", join(dir, "spec", "loop"));

  await assert.rejects(
    () => verifySpecs(dir, specCommitOid, ["spec/"], { repo: project.dir }),
    (error: unknown) => {
      assert.ok(isSpecMismatch(error), `expected SPEC_MISMATCH, got ${String(error)}`);
      assert.match(oneLine(error), /spec path is a symlink: "spec\/loop"/);
      return true;
    },
  );
});
