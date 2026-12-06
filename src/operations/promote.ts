/**
 * Validate a promotion request against the current `Proof` and hand the pair to
 * Git (MVP.md §2, §6, §8). Imports `domain` and `git/promote.ts` only: no app, no
 * workflow, no store, and it never assigns a phase — `workflow/job.ts` owns the
 * lifecycle write that carries the outcome.
 *
 * The order is load-bearing. Every shape check runs before Git is touched, so a
 * rejected request never moves a ref, and the pair that reaches Git is always the
 * *proof's* `{candidateOid, baselineOid}`, never the requested one: a request can
 * only confirm a proof, never redirect one. A stale `proofId` must never
 * authorize a different candidate, and a mismatched `candidateOid` must never
 * promote a candidate the operator did not name.
 *
 * Everything is async so the writer lock's `update` heartbeat stays alive
 * (MVP.md §9).
 */
import { ERROR_CODES, EspecError } from "../domain/errors.ts";
import type { Proof } from "../domain/models.ts";
import { promote } from "../git/promote.ts";

/** What the operator asked to promote: an identity pair, never a ref value. */
export interface PromotionRequest {
  readonly proofId: string;
  readonly candidateOid: string;
}

export interface ValidateAndPromoteInput {
  /** The job's current `Proof` session record, or undefined when none was written. */
  readonly proof: Proof | undefined;
  readonly request: PromotionRequest;
  /** Branch the proven baseline must still hold, e.g. `main`. */
  readonly branch: string;
  /** Repository that receives the ref move; defaults to the process cwd. */
  readonly repo?: string;
}

export interface PromoteResult {
  /** The OID the branch now holds: the proof's candidate, never the requested one. */
  readonly promoted: string;
}

/**
 * Reject a request that does not match the current passed proof, then promote the
 * proof's candidate with one CAS on the branch ref. Returns the promoted OID; the
 * caller decides the phase, the reason, and the terminal transition.
 */
export async function validateAndPromote(input: ValidateAndPromoteInput): Promise<PromoteResult> {
  const { proof, request } = input;

  if (proof === undefined) {
    throw new EspecError(
      ERROR_CODES.notFound,
      `no proof ${request.proofId} to promote; run PROVE first`,
    );
  }

  if (proof.verdict !== "passed") {
    throw new EspecError(
      ERROR_CODES.promoteStale,
      `proof ${proof.proofId} has verdict ${proof.verdict}; only a passed proof may be promoted`,
    );
  }

  // Identity first: a stale proofId must never authorize any candidate, so the
  // refusals name both sides and the requested candidate is never used.
  if (proof.proofId !== request.proofId) {
    throw new EspecError(
      ERROR_CODES.promoteStale,
      `proof ${proof.proofId} does not match requested proof ${request.proofId}`,
    );
  }

  if (proof.candidateOid !== request.candidateOid) {
    throw new EspecError(
      ERROR_CODES.promoteStale,
      `proof ${proof.proofId} proved candidate ${proof.candidateOid}, not requested ${request.candidateOid}`,
    );
  }

  await promote(input.branch, proof.candidateOid, proof.baselineOid, { repo: input.repo });
  return { promoted: proof.candidateOid };
}
