/**
 * Capture a stage directory as one Git commit (MVP.md §7). Git mechanics only:
 * no jobs, phases, or workflow imports (dependency rule 2).
 *
 * The flow is index build → `write-tree` → `commit-tree` → retention ref. The
 * index lives in an out-of-tree temp file, so no repository index is touched and
 * the stage dir never gets a `.git`. Identity and dates are explicit inputs
 * (`espec <espec@localhost>`, `spec.captureAt`), and every ambient `GIT_*` env
 * var is stripped: given the same tree, parent, message, identity and date, the
 * same commit OID is recomputed, which is the crash-recovery contract.
 *
 * Everything is async so the writer lock's `update` heartbeat stays alive while
 * trees are hashed (MVP.md §9).
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { cleanGitEnv } from "./env.ts";

export interface CaptureSpec {
  /** Commit the stage dir was materialized from; the new commit's only parent. */
  readonly baselineOid: string;
  /** Task id the retention ref is keyed by: `refs/espec/<taskId>`. */
  readonly taskId: string;
  /** Stable ISO 8601 timestamp, persisted before capture by the workflow. */
  readonly captureAt: string;
  /** Stable commit message; used verbatim. */
  readonly message: string;
}

export interface CaptureOptions {
  /**
   * Plain path constraint: every changed path must sit under one of these
   * prefixes (RED passes `specPaths`). Anything else is `CAPTURE_FAILED` before a
   * commit object or ref exists.
   */
  readonly restrictTo?: readonly string[];
  /** Repository that receives the objects; defaults to the process cwd. */
  readonly repo?: string;
}

/** Capture identity and dates, explicit so ambient config/clock cannot leak in. */
const CAPTURE_NAME = "espec";
const CAPTURE_EMAIL = "espec@localhost";

/** Full hexadecimal object id: SHA-1 (40) or SHA-256 (64). */
const OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * Names skipped at any depth in the stage dir (MVP.md §4). `.git` never becomes
 * tree content, and `.espec`/`node_modules` are host/agent scaffolding.
 */
const SKIP_PATHSPECS = [
  ":(exclude,glob)**/.git",
  ":(exclude,glob)**/.git/**",
  ":(exclude,glob)**/.espec",
  ":(exclude,glob)**/.espec/**",
  ":(exclude,glob)**/node_modules",
  ":(exclude,glob)**/node_modules/**",
];

/**
 * Commit the content of `dir` with `spec.baselineOid` as parent and retain it at
 * `refs/espec/<spec.taskId>`. Returns the new commit OID and the changed paths
 * relative to the baseline.
 */
export async function capture(
  dir: string,
  spec: CaptureSpec,
  opts: CaptureOptions = {},
): Promise<{ oid: string; changed: string[] }> {
  const repo = resolve(opts.repo ?? process.cwd());
  const stage = resolve(dir);
  // Both the retention ref and the commit parent are arguments Git would parse
  // as options if they began with `-`; validate them before any spawn (the
  // subcommands do not accept `--` before these positionals).
  const retention = retentionRef(spec.taskId);
  assertOid(spec.baselineOid, "baseline commit");
  const scratch = await mkdtemp(join(tmpdir(), "espec-capture-"));
  const indexPath = join(scratch, "index");

  try {
    const gitDir = (
      await runGit(["rev-parse", "--absolute-git-dir"], { cwd: repo, env: cleanGitEnv() })
    ).trim();
    if (gitDir.length === 0) {
      throw new EspecError(ERROR_CODES.captureFailed, `${repo} is not a git repository`);
    }

    // The stage dir is the work tree, the repo under `repo` is only the object
    // store, and the index is ours alone. Paths in the resulting tree are
    // relative to the stage dir, wherever it happens to live.
    const indexEnv: NodeJS.ProcessEnv = {
      ...cleanGitEnv(),
      GIT_DIR: gitDir,
      GIT_WORK_TREE: stage,
      GIT_INDEX_FILE: indexPath,
    };

    await runGit(["read-tree", "--empty"], { cwd: stage, env: indexEnv });
    // `--force` makes the skip list above the only filter: the staged tree's own
    // `.gitignore` cannot silently drop files from a capture (MVP.md §4).
    await runGit(["add", "--all", "--force", "--", ".", ...SKIP_PATHSPECS], {
      cwd: stage,
      env: indexEnv,
    });
    const tree = (await runGit(["write-tree"], { cwd: stage, env: indexEnv })).trim();
    assertOid(tree, "captured tree");

    const changed = await changedPaths(repo, spec.baselineOid, tree);
    assertRestricted(changed, opts.restrictTo);

    const identityEnv: NodeJS.ProcessEnv = {
      ...cleanGitEnv(),
      GIT_AUTHOR_NAME: CAPTURE_NAME,
      GIT_AUTHOR_EMAIL: CAPTURE_EMAIL,
      GIT_AUTHOR_DATE: spec.captureAt,
      GIT_COMMITTER_NAME: CAPTURE_NAME,
      GIT_COMMITTER_EMAIL: CAPTURE_EMAIL,
      GIT_COMMITTER_DATE: spec.captureAt,
    };

    // `-F -` keeps the message byte-for-byte as supplied (no cleanup pass).
    const oid = (
      await runGit(["commit-tree", tree, "-p", spec.baselineOid, "-F", "-"], {
        cwd: repo,
        env: identityEnv,
        input: spec.message,
      })
    ).trim();

    // The commit is not retained until this ref exists; recovery recomputes the
    // same OID and writes it again.
    await runGit(["update-ref", retention, oid], { cwd: repo, env: identityEnv });

    return { oid, changed };
  } finally {
    // Cleanup must never mask the capture failure that got us here: the scratch
    // dir lives under the OS tmpdir, so a failed `rm` is disposable noise.
    try {
      await rm(scratch, { recursive: true, force: true });
    } catch {
      // ignored on purpose
    }
  }
}

/**
 * The retention ref is built from the attempt's task id. Task ids are numeric
 * (the durable task counter), so refuse anything else rather than letting an
 * arbitrary string become Git ref syntax.
 */
function retentionRef(taskId: string): string {
  if (!/^[0-9]+$/.test(taskId)) {
    throw new EspecError(
      ERROR_CODES.captureFailed,
      `task id must be numeric to form refs/espec/<taskId>: ${JSON.stringify(taskId)}`,
    );
  }
  return `refs/espec/${taskId}`;
}

/** Verify a full object id before handing it to a Git subcommand. */
function assertOid(oid: string, label: string): void {
  if (!OID_PATTERN.test(oid)) {
    throw new EspecError(
      ERROR_CODES.captureFailed,
      `${label} is not a full object id: ${JSON.stringify(oid)}`,
    );
  }
}

/** Name-only, recursive diff between the baseline commit and the new tree. */
async function changedPaths(repo: string, baselineOid: string, tree: string): Promise<string[]> {
  // OIDs are validated, so neither operand can be read as an option; `--`
  // separates them from any pathspec that follows.
  assertOid(baselineOid, "baseline commit");
  assertOid(tree, "captured tree");
  const out = await runGit(
    ["diff", "--name-only", "--no-renames", "-z", baselineOid, tree, "--"],
    { cwd: repo, env: cleanGitEnv() },
  );
  return out.split("\0").filter((path) => path.length > 0);
}

function assertRestricted(changed: readonly string[], restrictTo: readonly string[] | undefined): void {
  if (restrictTo === undefined) return;
  const prefixes = restrictTo.map(normalizePrefix);
  const outside = changed.filter((path) => !prefixes.some((prefix) => under(path, prefix)));
  if (outside.length === 0) return;
  throw new EspecError(
    ERROR_CODES.captureFailed,
    `capture changed ${outside.length === 1 ? "path" : "paths"} outside ${formatPrefixes(restrictTo)}: ${outside.join(", ")}`,
  );
}

function normalizePrefix(prefix: string): string {
  return prefix.replace(/^\.\/+/, "").replace(/\/+$/, "");
}

/** A path is "under" a prefix when it equals it or starts with `prefix/`. */
function under(path: string, prefix: string): boolean {
  if (prefix.length === 0) return true;
  return path === prefix || path.startsWith(`${prefix}/`);
}

function formatPrefixes(prefixes: readonly string[]): string {
  return prefixes.map((prefix) => JSON.stringify(prefix)).join(", ");
}

interface GitRunOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly input?: string;
}

/** Run one git command asynchronously, returning stdout; non-zero exits are CAPTURE_FAILED. */
function runGit(args: readonly string[], opts: GitRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdin.on("error", () => {});
    child.once("error", (error: Error) => {
      reject(new EspecError(ERROR_CODES.captureFailed, `cannot run git ${args[0] ?? ""}: ${error.message}`, error));
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const detail = stderr.trim().length > 0 ? stderr.trim() : `exit ${String(code)}`;
      reject(
        new EspecError(
          ERROR_CODES.captureFailed,
          `git ${args.join(" ")} failed in ${opts.cwd}${signal === null ? "" : ` (signal ${signal})`}: ${detail}`,
        ),
      );
    });

    child.stdin.end(opts.input ?? "");
  });
}
