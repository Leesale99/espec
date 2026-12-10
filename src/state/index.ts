/**
 * The Vocabulary zone's public surface, and the only way into `src/state/`.
 *
 * What: the four doc families with their value types, the plan seed and its compiled validator, the planId-only
 * sentinel pair, `jobBranch`, the five signal tokens with `planSignalKey`/`attemptSignalKey`, the five entry tokens
 * with their validators, and the `JobBackend` port with its workspace/effect types — the typed truth of the machine.
 * Why: every other zone imports these shapes by name, so one barrel makes the contract explicit and lets each file
 * inside stay one intent. This zone may import pi-durable's DSL and pi-schema and nothing else of ours; it owns no
 * task, no writer, and no clock, so a shape can be read without opening a session. Consumers: composition,
 * workflow, context, and the ui boundary types.
 */
export {
  ABSENT_PLAN_SEED,
  PlanDoc,
  PlanSeed,
  PlanSeedValidator,
  WORKSPACE_BACKENDS,
  isUncommittedPlan,
  jobBranch,
  type PlanContent,
  type PlanDocValue,
  type PlanProveCheck,
  type PlanStep,
  type PlanWorkspace,
  type WorkspaceBackend,
} from "./plan.ts";
export {
  JOB_PHASES,
  JobDoc,
  type ApprovedPlan,
  type GateReceipt,
  type GateReceipts,
  type JobDivergence,
  type JobDocValue,
  type JobOutcome,
  type JobPhase,
  type ParkReason,
  type ParkReceipt,
  type PhaseAttempts,
  type PhaseRun,
  type PromoteReceipt,
  type ProofReceipt,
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
  GATE_VERBS,
  GateDecision,
  GateDecisionValidator,
  PlanEvent,
  PlanEventValidator,
  ProofEvent,
  ProofEventValidator,
  RECONCILIATION_KINDS,
  ReconciliationEvent,
  ReconciliationEventValidator,
  ToolAudit,
  ToolAuditValidator,
  type GateDecisionData,
  type GateVerb,
  type PlanEventData,
  type ProofEventData,
  type ReconciliationEventData,
  type ReconciliationKind,
  type ToolAuditData,
} from "./entries.ts";
export {
  JobLandingRefused,
  type JobBackend,
  type JobExecutionEnv,
  type JobLandInput,
  type JobLandResult,
  type JobPrepareInput,
  type JobVerifyInput,
  type JobVerifyKind,
  type JobVerifyResult,
  type JobWorkspace,
} from "./backend.ts";
