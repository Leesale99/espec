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
 * Ambient `GIT_*` vars are stripped (`env.ts`) and everything is async so the
 * writer lock's `update` heartbeat stays alive (MVP.md §9).
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import { cleanGitEnv } from "./env.ts";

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

  const update = await runGit(repo, ["update-ref", ref, candidateOid, baselineOid]);
  if (update.code === 0) return;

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
      reject(
        new EspecError(
          ERROR_CODES.promoteStale,
          `cannot run git ${args[0] ?? ""} in ${cwd}: ${error.message}`,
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
