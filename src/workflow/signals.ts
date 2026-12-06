/**
 * Signal definitions and payload types (MVP.md §2, §6). A signal is the only
 * way a human decision reaches the lifecycle: the workflow sleeps on a key, and
 * the wake consumes it (one wait per key). The spec gate is keyed by the RED
 * attempt's task id, so a retry's new attempt is a fresh single-use key. The
 * promote request is keyed by the job's PROVE id, so one proof authorizes at
 * most one promotion and a late `/promote` cannot spend a newer proof's wake.
 * The stage retry is keyed by the *failed* attempt's task id: a retry appends a
 * new attempt, so its next failure names a fresh single-use key for free.
 */
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineSignal } from "@earendil-works/pi-durable";

/** `/approve` payload: the exact spec commit the operator approved. */
export interface SpecApprovalPayload {
  readonly specCommitOid: string;
}

/**
 * Spec-gate signal. The workflow matches the payload against the current
 * attempt's `capturedOid`; a mismatch is a human problem, never an advance.
 */
export const specApproval = defineSignal({
  name: "espec.specApproval",
  version: 1,
  schema: obj({ specCommitOid: str() }),
});

/** `/promote` payload: the candidate the operator believes it is promoting. */
export interface PromotePayload {
  readonly candidateOid: string;
}

/**
 * Promote signal. The workflow sleeps on it after a passed PROVE and keys it by
 * the proof's `proofId` (single-use per key): the payload only re-confirms the
 * candidate, so a wake can never promote something the proof did not prove.
 */
export const promoteRequest = defineSignal({
  name: "espec.promote",
  version: 1,
  schema: obj({ candidateOid: str() }),
});

/** Which stage `/retry` re-runs. */
export type RetryStage = "red" | "green";

/** `/retry <stage> [--note ...]` payload: the stage to re-run and why. */
export interface StageRetryPayload {
  readonly stage: RetryStage;
  /** The operator's one-line reason; absent when the command gave none. */
  readonly note?: string;
}

/**
 * Stage-retry signal. The workflow sleeps on it while parked at `needs_human`, so
 * a retry is never pre-authorized from a phase that can still make progress. The
 * key is the last attempt's task id and is single-use: the retry appends a new
 * attempt, whose own failure parks on a different key, so one park can only ever
 * be retried once.
 */
export const stageRetry = defineSignal({
  name: "espec.stageRetry",
  version: 1,
  schema: obj({ stage: oneOf(["red", "green"]), note: opt(str()) }),
});
