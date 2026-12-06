/**
 * The complete host-controlled PROVE procedure (MVP.md §8): materialize the
 * candidate into a fresh dir, overlay the approved spec paths from
 * `specCommitOid`, run `checks.prove` in order stopping at the first non-zero
 * exit, then `verifySpecs` so a spec mutated mid-run still fails the verdict.
 *
 * This module is the only constructor and writer of `Proof` in `src/`: dependency
 * rule 4 of MVP.md §11 says so, and `writeProof` below is the single write path.
 * It does not choose the next workflow phase — the workflow persists the phase
 * and the one-line reason and owns the commit that carries the proof write. No
 * agent, no prompt, no workflow import, no Git mechanics reimplemented here.
 *
 * Order is load-bearing (MVP.md §8): the overlay source is `specCommitOid`, never
 * the working tree or the branch tip, and verification runs *after* the checks.
 * Everything is async so the writer lock's `update` heartbeat stays alive
 * (MVP.md §9). A `SPEC_MISMATCH` is a failed verdict, not a thrown error; the only
 * error code this module knows is MVP.md §5's `SPEC_MISMATCH`.
 */
import { rm } from "node:fs/promises";

import type { Tx } from "@earendil-works/pi-durable";

import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import type { Proof } from "../domain/models.ts";
import { runChecks } from "../execution/checks.ts";
import { materialize, overlay } from "../git/materialize.ts";
import { verifySpecs } from "../git/verify.ts";
import { ProofDoc } from "../runtime/store/index.ts";

export interface ProveInput {
  readonly projectDir: string;
  readonly jobId: string;
  /** Caller-derived, stable for a given PROVE run. */
  readonly proofId: string;
  /** Fresh PROVE dir, e.g. `.espec/work/<jobId>/prove-<n>`. */
  readonly workDir: string;
  /** One log per check, e.g. `.espec/logs/<proofId>`. */
  readonly logDir: string;
  readonly candidateOid: string;
  readonly specCommitOid: string;
  readonly baselineOid: string;
  readonly specPaths: readonly string[];
  readonly checks: readonly (readonly string[])[];
  /** Aborting stops the procedure; checks are killed and the run fails. */
  readonly signal?: AbortSignal;
  /** Deadline per `checks.prove` argv in milliseconds. */
  readonly timeoutMs?: number;
}

export type ProofVerdict = "passed" | "failed";

export interface ProveResult {
  readonly proof: Proof;
  /** One line; only set when the verdict is `failed`. */
  readonly reason?: string;
}

/**
 * Run the whole PROVE procedure and return the `Proof` plus a one-line reason
 * when it failed. `passed` iff every recorded check exited 0 and `verifySpecs`
 * threw nothing; anything else is `failed`.
 */
export async function runProve(input: ProveInput): Promise<ProveResult> {
  // 1. Fresh candidate materialization: a reused PROVE dir must not keep stale files.
  await rm(input.workDir, { recursive: true, force: true });
  await materialize(input.candidateOid, input.workDir, { repo: input.projectDir });

  // 2. The approved spec bytes, from the approved commit — never the working tree.
  await overlay(input.specCommitOid, input.workDir, input.specPaths, { repo: input.projectDir });

  // 3. checks.prove in argv order, stopping at the first non-zero exit.
  const results = await runChecks(input.workDir, input.checks, input.logDir, {
    stopOnFailure: true,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  });
  const checks = results.map((result) => ({
    argv: result.argv,
    exitCode: result.exitCode,
    logPath: result.logPath,
  }));

  // 4. verifySpecs after the checks, so candidate code that mutates a spec mid-run
  //    still fails the verdict. Only a mismatch is a verdict; any other error is real.
  const mismatch = await specMismatch(input);

  const failedCheck = checks.find((check) => check.exitCode !== 0);
  if (failedCheck !== undefined) {
    const stopped = results.find((result) => result.exitCode !== 0)?.reason;
    return {
      proof: buildProof(input, checks, "failed"),
      reason: oneLine(
        stopped ??
          `checks.prove failed: ${failedCheck.argv.join(" ")} (exit ${String(failedCheck.exitCode)})`,
      ),
    };
  }
  if (mismatch !== undefined) {
    return {
      proof: buildProof(input, checks, "failed"),
      reason: oneLine(`SPEC_MISMATCH: ${mismatch.message}`),
    };
  }

  return { proof: buildProof(input, checks, "passed") };
}

/**
 * Persist the proof into the session doc family keyed by `jobId` (MVP.md §3): the
 * record must outlive the job task, whose task-scoped documents retire at terminal.
 * This writer lives here because dependency rule 4 makes `operations/prove.ts` the
 * only module that writes `Proof`; the workflow still owns the commit and the phase.
 */
export async function writeProof(tx: Tx, proof: Proof): Promise<void> {
  const draft = await tx.doc(ProofDoc, proof.jobId, proof.jobId);
  assignJson(draft, proof);
}

/** `SPEC_MISMATCH` from `verifySpecs`, or `undefined` when the specs verify. */
async function specMismatch(input: ProveInput): Promise<EspecError | undefined> {
  try {
    await verifySpecs(input.workDir, input.specCommitOid, input.specPaths, { repo: input.projectDir });
    return undefined;
  } catch (error) {
    if (error instanceof EspecError && error.code === ERROR_CODES.specMismatch) return error;
    // Spawn failures and anything unexpected stay real errors (MVP.md §5 has no code for them here).
    throw error;
  }
}

function buildProof(
  input: ProveInput,
  checks: Proof["checks"],
  verdict: ProofVerdict,
): Proof {
  return {
    proofId: input.proofId,
    jobId: input.jobId,
    specCommitOid: input.specCommitOid,
    candidateOid: input.candidateOid,
    baselineOid: input.baselineOid,
    checks,
    verdict,
  };
}

function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }
}

/**
 * Collapse every whitespace run to one space: a `ProveResult.reason` is one line
 * at this boundary, even when the argv or Git's own text inside it is multi-line.
 */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
