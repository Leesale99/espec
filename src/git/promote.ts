/**
 * Move the branch ref onto a proven candidate (MVP.md §2, §6). Git mechanics
 * only: no jobs, phases, approval, or workflow/operations/app imports
 * (dependency rule 2).
 *
 * `git update-ref refs/heads/<branch> <candidate> <baseline>` is the whole
 * decision: it moves the ref only while the ref still holds the proven baseline,
 * so a concurrent move can never be overwritten and there is no pre-check window
 * to lose. The CAS comes first and the classification second: on a refusal the
 * ref is re-read, because Git's "cannot lock ref" text cannot tell "already at
 * the candidate" (the postcondition holds) from "moved somewhere else" (stale).
 *
 * After a successful CAS the checked-out worktree is synced when, and only when,
 * HEAD is a symref to that branch and the worktree and index are clean. Otherwise
 * `git status` would show wholesale divergence and a manual commit could drag the
 * branch back to the baseline. The ref move is the contract, so the sync is
 * best-effort: a crash between `update-ref` and `read-tree` leaves the ref moved
 * and the worktree stale, which `git reset --hard` repairs.
 *
 * Ambient `GIT_*` vars are stripped (`env.ts`) and everything is async so the
 * writer lock's `update` heartbeat stays alive (MVP.md §9).
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { cleanGitEnv } from "./env.ts";

/** Full hexadecimal object id: SHA-1 (40) or SHA-256 (64). */
const OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export interface PromoteOptions {
  /** Repository whose branch ref moves; defaults to the process cwd. */
  readonly repo?: string;
}

/**
 * Compare-and-swap `refs/heads/<branch>` from `baselineOid` to `candidateOid`.
 * Resolves when the ref now points at the candidate — moved by this call, or
 * already there. Throws `PROMOTE_ALREADY` for the latter and `PROMOTE_STALE`
 * for a ref that moved elsewhere, carrying Git's own text.
 */
export async function promote(
  branch: string,
  candidateOid: string,
  baselineOid: string,
  opts: PromoteOptions = {},
): Promise<void> {
  const repo = resolve(opts.repo ?? process.cwd());
  const ref = `refs/heads/${branch}`;
  // `update-ref` and `read-tree` take these as positionals without a `--`
  // separator, so validate instead: neither can then be read as an option.
  assertOid(candidateOid, "candidate");
  assertOid(baselineOid, "baseline");

  const update = await runGit(repo, ["update-ref", ref, candidateOid, baselineOid]);
  if (update.code === 0) {
    // The ref move already happened, so the worktree sync cannot fail the
    // promotion: a stale worktree is recoverable, a reported failure is not.
    try {
      await syncWorktree(repo, ref, baselineOid, candidateOid);
    } catch {
      // ignored on purpose
    }
    return;
  }

  // Classified only after the CAS refused, and only by re-reading the ref.
  const current = await runGit(repo, ["rev-parse", `${ref}^{commit}`]);
  if (current.code === 0 && current.stdout.trim() === candidateOid) {
    throw new EspecError(
      ERROR_CODES.promoteAlready,
      `${ref} already points at ${candidateOid}; nothing to promote`,
    );
  }

  const detail = update.stderr.trim();
  throw new EspecError(
    ERROR_CODES.promoteStale,
    detail.length > 0 ? detail : `git update-ref ${ref} refused (exit ${String(update.code)})`,
  );
}

interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Point the checked-out branch's index and tracked files at `oid` after the ref
 * moved. Guarded on the symref and on cleanliness so a detached HEAD, another
 * branch, or uncommitted operator work is never touched.
 *
 * Cleanliness is measured against `baseline`, not `HEAD`: the CAS has already
 * moved the ref, so HEAD now names the candidate while the index/worktree still
 * hold the proven baseline.
 */
async function syncWorktree(repo: string, ref: string, baseline: string, oid: string): Promise<void> {
  const head = await runGit(repo, ["symbolic-ref", "--quiet", "HEAD"]);
  if (head.code !== 0 || head.stdout.trim() !== ref) return;

  // `diff --quiet` exits 1 when something differs; any other non-zero (e.g. an
  // unreadable repository) also means "do not touch the worktree".
  const staged = await runGit(repo, ["diff", "--cached", "--quiet", baseline, "--"]);
  if (staged.code !== 0) return;
  const unstaged = await runGit(repo, ["diff", "--quiet", baseline, "--"]);
  if (unstaged.code !== 0) return;

  // Low-level and mechanical: updates the index and the tracked files, leaves
  // untracked files alone, and never rewrites the ref (already at `oid`).
  await runGit(repo, ["read-tree", "-u", "--reset", oid]);
}

/** Verify a full object id before handing it to a Git subcommand. */
function assertOid(oid: string, label: string): void {
  if (!OID_PATTERN.test(oid)) {
    throw new EspecError(
      ERROR_CODES.promoteStale,
      `${label} is not a full object id: ${JSON.stringify(oid)}`,
    );
  }
}

/** Run one git command asynchronously; a non-zero exit is a result, not a throw. */
function runGit(cwd: string, args: readonly string[]): Promise<GitResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", [...args], {
      cwd,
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
      // Spawn failure is "the tool is broken", not "the ref moved": say so
      // explicitly. The code vocabulary has no transport entry, so it stays
      // PROMOTE_STALE (MVP.md §5: the detail rides in the message).
      reject(
        new EspecError(
          ERROR_CODES.promoteStale,
          `git could not be executed in ${cwd}: git ${args[0] ?? ""} failed to start: ${error.message}`,
          error,
        ),
      );
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      resolvePromise({
        code: code ?? -1,
        stdout,
        stderr: signal === null ? stderr : `${stderr}${stderr.length > 0 ? " " : ""}(signal ${signal})`,
      });
    });
  });
}
