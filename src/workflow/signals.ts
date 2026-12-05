/**
 * Signal definitions and payload types (MVP.md §2, §6). A signal is the only
 * way a human decision reaches the lifecycle: the workflow sleeps on a key, and
 * the wake consumes it (one wait per key). The spec gate is keyed by the RED
 * attempt's task id, so a retry's new attempt is a fresh single-use key.
 *
 * Promote's signal is added in Phase 4; nothing here knows about it.
 */
import { obj, str } from "@earendil-works/pi-schema";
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
