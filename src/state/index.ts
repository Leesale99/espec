/**
 * The Vocabulary zone's public surface, and the only way into `src/state/`.
 *
 * Why: doc families, signal tokens, entry tokens, and their value types are the typed truth every
 * other zone imports by name; a single barrel keeps that contract explicit and lets the files
 * inside stay one-intent-per-file. Nothing here imports the engine, storage, or a Harness — this
 * module is pure durable vocabulary.
 *
 * Depends on: pi-durable's DSL and pi-schema. Consumers: composition, workflow, context, and ui.
 */
export {
  ABSENT_PLAN_SEED,
  PlanDoc,
  PlanSeed,
  isUncommittedPlan,
  type PlanContent,
  type PlanDocValue,
  type PlanProveCheck,
} from "./plan.ts";
export {
  JOB_PHASES,
  JobDoc,
  type ApprovedPlan,
  type GateReceipt,
  type GateReceipts,
  type HumanInterventionReceipt,
  type JobDocValue,
  type JobOutcome,
  type JobPhase,
  type PhaseAttempts,
  type PhaseRun,
  type PromoteReceipt,
  type ProofReceipt,
  type RetryReceipt,
  type SpecApprovalReceipt,
} from "./job.ts";
export {
  ProofDoc,
  type CheckOutcome,
  type CheckStatus,
  type ProofDocValue,
  type ProofVerdict,
  type ProofVerdictReceipt,
} from "./proof.ts";
export { SandboxDoc, type SandboxDocValue, type SandboxRef } from "./sandbox.ts";
export {
  HumanIntervention,
  PromoteRequest,
  RetryRequest,
  SpecApproval,
  StartRequest,
  attemptSignalKey,
  planSignalKey,
  type HumanInterventionValue,
  type PromoteRequestValue,
  type RetryRequestValue,
  type RetryScope,
  type SignalPayload,
  type SpecApprovalValue,
  type StartRequestValue,
} from "./signals.ts";
export {
  GateDecision,
  PlanEvent,
  ProofEvent,
  ToolAudit,
  type GateDecisionData,
  type GateVerb,
  type PlanEventData,
  type ProofEventData,
  type ToolAuditData,
} from "./entries.ts";
