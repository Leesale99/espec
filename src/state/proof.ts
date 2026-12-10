/**
 * ProofDoc — the mechanical verdict on one plan's work, with the journaled evidence behind it: PROVE is the only
 * phase with no agent, so its authority is check-task outcomes and never a model's prose (D6).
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
