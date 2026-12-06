/**
 * Materialize a commit's tree into an empty directory (MVP.md §7): `git archive`
 * piped into `tar -x`. No worktrees and no `.git` in the stage dir. The optional
 * `minus` list (RED/GREEN pass `specPaths`) is deleted after extraction.
 *
 * `overlay` shares the same plumbing for PROVE (MVP.md §8 step 2): one path at a
 * time from the approved spec commit, extracted over an existing candidate dir.
 *
 * `changedPaths` is the read-only counterpart: the name-only diff between two
 * commits that `espec log` prints beside the live writer (MVP.md §9).
 *
 * Everything here is async so the writer lock's `update` heartbeat is never
 * starved by archiving (MVP.md §9). Git mechanics only: no workflow, operations
 * or app imports (dependency rule 2).
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { cleanGitEnv } from "./env.ts";

export interface MaterializeOptions {
  /** Paths (files or directories) to delete after extraction, e.g. `specPaths`. */
  readonly minus?: readonly string[];
  /** Repository to archive from; defaults to the process cwd. */
  readonly repo?: string;
}

export interface OverlayOptions {
  /** Repository holding the overlay commit; defaults to the process cwd. */
  readonly repo?: string;
}

export interface ChangedPathsOptions {
  /** Repository holding both commits; defaults to the process cwd. */
  readonly repo?: string;
}

/** Extract `oid`'s tree into `dir`, creating `dir` when it does not exist. */
export async function materialize(
  oid: string,
  dir: string,
  opts: MaterializeOptions = {},
): Promise<void> {
  const repo = opts.repo ?? process.cwd();
  const target = resolve(dir);
  await mkdir(target, { recursive: true });
  await archiveInto(oid, repo, target);

  for (const path of opts.minus ?? []) {
    const trimmed = path.replace(/^\.\/+/, "").replace(/\/+$/, "");
    if (trimmed.length === 0) continue;
    await rm(inside(target, trimmed), { recursive: true, force: true });
  }
}

/**
 * Extract `paths` from `oid` over an already materialized `dir`, overwriting the
 * bytes the candidate tree put there. A path the commit does not contain fails
 * with git's own stderr.
 */
export async function overlay(
  oid: string,
  dir: string,
  paths: readonly string[],
  opts: OverlayOptions = {},
): Promise<void> {
  const repo = opts.repo ?? process.cwd();
  const target = resolve(dir);

  for (const path of paths) {
    const trimmed = path.replace(/^\.\/+/, "").replace(/\/+$/, "");
    if (trimmed.length === 0) continue;
    await archiveInto(oid, repo, target, [trimmed]);
  }
}

/**
 * The added, modified and deleted paths between two commits, name-only and in
 * git's own order. Read-only: it touches no ref, index or worktree, so it is
 * safe beside a live writer. A commit git cannot read (pruned, never captured)
 * is `NOT_FOUND` carrying git's own stderr.
 */
export async function changedPaths(
  fromOid: string,
  toOid: string,
  opts: ChangedPathsOptions = {},
): Promise<string[]> {
  const repo = opts.repo ?? process.cwd();
  const stdout = await runGit(["diff", "--name-only", "--no-renames", fromOid, toOid], repo);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Resolve a config-supplied relative path against the stage dir, refusing paths
 * that escape it (`specPaths` comes from the operator's config, so a `../` is a
 * config mistake, not a traversal vector).
 */
function inside(dir: string, path: string): string {
  const full = resolve(dir, path);
  if (full !== dir && !full.startsWith(dir + sep)) {
    throw new Error(`"${path}" escapes the materialize target ${dir}`);
  }
  return full;
}

interface SpawnOutcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
}

/** Wire `git archive <oid> [-- <paths>]` straight into `tar -x -C <dir>`; no shell, no temp file. */
async function archiveInto(
  oid: string,
  repo: string,
  dir: string,
  paths: readonly string[] = [],
): Promise<void> {
  const request = paths.length === 0 ? oid : `${oid} -- ${paths.join(" ")}`;
  const pathspec = paths.length === 0 ? [] : ["--", ...paths];
  const producer = spawn("git", ["archive", "--format=tar", oid, ...pathspec], {
    cwd: repo,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const consumer = spawn("tar", ["-x", "-C", dir], {
    stdio: ["pipe", "ignore", "pipe"],
  });

  const produced = collect(producer);
  const extracted = collect(consumer);

  // A stream error (EPIPE when tar exits early, or a killed git) surfaces through
  // the exit codes below; the stream itself must not throw asynchronously.
  producer.stdout.on("error", () => {});
  consumer.stdin.on("error", () => {});
  producer.stdout.pipe(consumer.stdin);

  const [fromGit, fromTar] = await Promise.all([produced, extracted]);
  if (fromTar.code !== 0) {
    throw new Error(`tar extraction failed in ${dir}${describe(fromTar)}`);
  }
  if (fromGit.code !== 0) {
    throw new Error(`git archive ${request} failed in ${repo}${describe(fromGit)}`);
  }
}

function collect(child: ChildProcess): Promise<SpawnOutcome> {
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return new Promise((resolve) => {
    child.once("error", (error: Error) => {
      resolve({ code: null, signal: null, stderr: `${stderr}\n${error.message}` });
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      resolve({ code, signal, stderr });
    });
  });
}

/** Run one read-only git command, returning stdout; a non-zero exit is NOT_FOUND. */
function runGit(args: readonly string[], repo: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd: repo,
      env: cleanGitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error: Error) => {
      reject(
        new EspecError(ERROR_CODES.notFound, `cannot run git ${args[0] ?? ""}: ${error.message}`, error),
      );
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const detail = stderr.trim().length > 0 ? stderr.trim() : `exit ${String(code)}`;
      reject(
        new EspecError(
          ERROR_CODES.notFound,
          `git ${args.join(" ")} failed in ${repo}${signal === null ? "" : ` (signal ${signal})`}: ${detail}`,
        ),
      );
    });
  });
}

function describe(outcome: SpawnOutcome): string {
  const where = outcome.signal === null ? `exit ${String(outcome.code)}` : `signal ${outcome.signal}`;
  const stderr = outcome.stderr.trim();
  return stderr.length === 0 ? ` (${where})` : ` (${where}): ${stderr}`;
}
