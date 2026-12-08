/**
 * ProofDoc — the mechanical verdict on one plan's work, with the evidence behind it.
 *
 * What: one `CheckOutcome` per journaled evidence check per attempt, and the single verdict receipt PROVE settles.
 * Why: PROVE is the only phase with no agent. Its authority is the journaled outcome of child check tasks (D6),
 * so the verdict must be a committed document that no model writes and every gate reads as a receipt rather than
 * recomputes. Checks accumulate across attempts (each outcome carries its own `attempt`), so a retry adds evidence
 * instead of erasing the failed run that justified it.
 * Depends on: pi-durable's document DSL only. Consumers: `workflow/prove.ts` (sole writer), the promote gate, the
 * phase sections, the guard suite, and UI watchers.
 */
import { defineDocFamily } from "@earendil-works/pi-durable";

/** One check's own result. `skipped` is evidence too: a fail-fast short-circuit says so. */
export type CheckStatus = "passed" | "failed" | "skipped";

/** One evidence check, journaled by the check child task before any gate reads it. */
export type CheckOutcome = {
  /** Check kind, e.g. `build`, `tests`, `lint`, `diff`. */
  check: string;
  /** The prove attempt this outcome belongs to. */
  attempt: number;
  status: CheckStatus;
  /** The external command that produced the evidence. */
  command?: string;
  exitCode?: number;
  /** Journaled reference to the captured output (check task entry or artifact path). */
  outputRef?: string;
  at: number;
};

export type ProofVerdict = "passed" | "failed" | "inconclusive";

/** What the prove attempt judged, and when. Absent until PROVE settles. */
export type ProofVerdictReceipt = {
  verdict: ProofVerdict;
  attempt: number;
  at: number;
};

export type ProofDocValue = {
  checks: CheckOutcome[];
  verdict: ProofVerdictReceipt | null;
};

export const ProofDoc = defineDocFamily<ProofDocValue, { planId: string }>({
  kind: "espec.proof",
  version: 1,
  scope: "session",
  family: true,
  // The planId is the key; pi-durable only needs a seed to materialize an absent member.
  initial: () => ({ checks: [], verdict: null }),
  // Checks accumulate per attempt; a base every 64 deltas bounds replay of the evidence list.
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});
