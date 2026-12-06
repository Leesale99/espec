/**
 * The stored document families and the constants that name them: the
 * task-scoped `Job` checkpoint, the session-scoped `Plan` and `Proof` records,
 * and the `.espec/state.sqlite` location. Only these tokens describe what is on
 * disk; `queries.ts` reads them, `workflow/plan.ts` writes `PlanDoc`, and
 * `operations/prove.ts` writes `ProofDoc`. The rest of the tree sees them through
 * the store barrel.
 */
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";

/** Disposable project state lives under this directory; only state.sqlite is not regenerable. */
export const ESPEC_DIR = ".espec";
export const STATE_FILE = "state.sqlite";

/** Job task kind (MVP.md §2: `/start` refuses SLOT_BUSY if any `espec.job` task is non-terminal). */
export const JOB_TASK_KIND = "espec.job";
export const JOB_DOC_KIND = "espec.job";
export const PLAN_DOC_KIND = "espec.plan";
export const PROOF_DOC_KIND = "espec.proof";

/**
 * pi-durable document tokens require a `JsonObject` (an implicit index
 * signature), while the domain shapes are plain interfaces. The stored value is
 * the `Job` shape; this module casts at the typed boundary and never changes the
 * domain interface.
 */
type JsonDoc = Record<string, JsonValue>;

/**
 * The task-scoped `Job` checkpoint. Only `workflow/job/` will write it in later
 * phases; Phase 1 seeds it from the test factory and only reads it here.
 */
export const JobDoc = defineDoc<JsonDoc>({
  kind: JOB_DOC_KIND,
  version: 1,
  scope: "task",
  initial: () => ({
    jobId: "",
    planId: "",
    rev: 0,
    baselineOid: "",
    phase: "red",
    attempts: [],
  }),
  checkpointWhen: () => true,
});

/**
 * The session-scoped `Plan` record, keyed by `planId` (MVP.md §3). `workflow/plan.ts`
 * is its only writer; this module reads it for the dashboard and the default
 * `/start` subject.
 */
export const PlanDoc = defineDocFamily<JsonDoc, string>({
  kind: PLAN_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: (planId) => ({
    planId,
    rev: 0,
    goal: "",
    body: "",
    createdAt: new Date().toISOString(),
  }),
  checkpointWhen: () => true,
});

/**
 * The session-scoped `Proof` record, keyed by `jobId` (MVP.md §3). It must not
 * live on the job task, because task-scoped documents retire when the task turns
 * terminal (§14 fact 4). `operations/prove.ts` is its only writer; the workflow
 * persists it as `tx.doc(ProofDoc, jobId, jobId)`, exactly as `workflow/plan.ts`
 * does for `PlanDoc`.
 */
export const ProofDoc = defineDocFamily<JsonDoc, string>({
  kind: PROOF_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: (jobId) => ({
    proofId: "",
    jobId,
    specCommitOid: "",
    candidateOid: "",
    baselineOid: "",
    checks: [],
    verdict: "failed",
  }),
  checkpointWhen: () => true,
});
