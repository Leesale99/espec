/**
 * PlanDoc — the admitted plan as data: its pi-schema seed, the family keyed by planId, and the job branch name.
 *
 * What: `PlanSeed` (the pi-schema shape `commitPlan` validates), `PlanContent` (exactly what that seed accepts),
 * `PlanDoc` (the `espec.plan` session family keyed by planId), the uncommitted-plan sentinel every reader shares,
 * and `jobBranch(planId)` — a pure function of the planId, no clock and no randomness.
 * Why: a plan is admitted once and everything after it (signal keys, gate receipts, phase context) resolves through
 * the planId, so validating the content at admission is what makes "the plan says so" a mechanical fact instead of
 * prose a model may soften. `jobBranch` is here rather than in git code because it is a naming rule of the
 * vocabulary; `composition/backend-git.ts` only provisions whatever name this function returns.
 * Depends on: pi-durable's document DSL and pi-schema only. Consumers: the `commitPlan`/`amendPlan` verbs (sole
 * writers), `workflow/job.ts` (reads the plan inside the commit that freezes it), the phase sections,
 * `composition/backend-git.ts`, and UI watchers.
 */
import { defineDocFamily, type TaskId } from "@earendil-works/pi-durable";
import { arr, compile, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";

/**
 * The workspace backends a plan may name. Only `host` is implemented in the MVP; the sandbox tiers and the remote
 * tier are post-MVP vocabulary the seed accepts so a plan written today stays readable, while admission refuses a
 * non-`host` backend until its backend exists (Phase 7).
 */
export const WORKSPACE_BACKENDS = ["host", "sbx", "sbx-detached", "remote"] as const;

export type WorkspaceBackend = (typeof WORKSPACE_BACKENDS)[number];

/** One concrete change GREEN must make, with the files it expects to touch. */
const PlanStepSeed = obj({
  action: str({ minLength: 1, description: "One concrete change the GREEN phase must make." }),
  files: opt(arr(str({ minLength: 1, description: "Repository-relative path the step touches." }))),
});

/** One step of the plan, as admitted. */
export type PlanStep = Static<typeof PlanStepSeed>;

/**
 * One evidence check PROVE runs in the phase workspace, and how it joins the others.
 *
 * Why: the plan, not the workflow, says what proof the work owes (build, tests, lint, diff, ...). `mode` decides
 * composition: `failFast` stops its group at the first failure, while `allSettled` evidence is independent and
 * always accumulates. Omitted mode means `allSettled` (the admission default, applied by the verb, not the
 * schema — validation never inserts values).
 */
const ProveCheckSeed = obj({
  name: str({ minLength: 1, description: "Check name, for example `build`, `tests`, or `lint`." }),
  command: str({ minLength: 1, description: "The exact command the check runs in the phase workspace." }),
  mode: opt(
    oneOf(["failFast", "allSettled"], {
      description: "Join mode; `allSettled` is the admission default, `failFast` short-circuits its group.",
    }),
  ),
});

/** One plan-declared evidence check, as admitted. */
export type PlanProveCheck = Static<typeof ProveCheckSeed>;

/**
 * Where the job's work happens: the backend that provisions it and the landing branch it targets.
 *
 * Why: the backend choice is frozen into the `JobTask` input at admission, so a plan cannot change a running
 * job's isolation tier, and `target` is what PROMOTE lands into. A plan that omits the workspace fails closed:
 * the host backend refuses to land without a target and the env callback resolves nothing.
 */
const PlanWorkspaceSeed = obj({
  backend: opt(oneOf(WORKSPACE_BACKENDS, { description: "Isolation tier; the MVP admits only `host`." })),
  target: str({ minLength: 1, description: "The landing branch the job promotes into, for example `main`." }),
});

/** The plan's workspace declaration, as admitted. */
export type PlanWorkspace = Static<typeof PlanWorkspaceSeed>;

/**
 * The minimal executable plan, validated at admission. Evolving this shape is a contract decision for every
 * stored member (document `version` + `migrate`), not an incidental edit. Objects are closed: an unknown field is
 * a rejection, so a plan cannot smuggle a setting the workflow never reads.
 */
export const PlanSeed = obj({
  summary: str({ minLength: 1, description: "What the plan achieves, in one paragraph." }),
  steps: arr(PlanStepSeed, { minItems: 1, description: "The change, in order; a plan with no step is not a plan." }),
  /**
   * How the plan's tests are run. RED's capture check is the gate evidence, so the command travels with the plan
   * instead of being guessed by the workflow; a plan without one omits it and RED fails closed.
   */
  capture: opt(
    obj({
      command: str({ minLength: 1, description: "The test command RED's capture check runs, for example `pnpm test`." }),
    }),
  ),
  /**
   * The evidence suite PROVE runs. Additive: a plan that declares none is proved by a single check re-running the
   * capture command, so every admitted plan still gets a proof.
   */
  prove: opt(arr(ProveCheckSeed, { description: "Evidence checks PROVE runs, in plan order." })),
  workspace: opt(PlanWorkspaceSeed),
});

/** The plan content type: exactly what `PlanSeed` accepts. */
export type PlanContent = Static<typeof PlanSeed>;

/**
 * The compiled admission validator: `check` for a boolean, `validate` for `{ ok, value } | { ok, errors }` with a
 * JSON Pointer per failing keyword. Compiled once here so every validator call site shares one program.
 */
export const PlanSeedValidator = compile(PlanSeed);

/** One plan member, keyed by planId. */
export type PlanDocValue = {
  plan: PlanContent;
  /**
   * The sha-256 of `plan`, written by the same commit that wrote the content.
   *
   * Why it travels on the document: composition owns the one digest implementation (rule 3) and the workflow zone may
   * not hash, but the spec gate must record a digest of the bytes it froze. Carrying the digest beside the content makes
   * `PlanDoc.planDigest` the digest of `PlanDoc.plan` for every committed member, so a freeze that read the document
   * names exactly the content it stored — even when an amendment landed between the approval and the freeze.
   */
  planDigest: string;
  /** The supervisor task admitted with this plan; the signal index for every plan gate. */
  jobTaskId: TaskId;
  createdAt: number;
  amendedAt: number;
};

/**
 * The branch the job's worktrees hang off, derived from the planId alone.
 *
 * Why: PROMOTE lands a branch, and a name that came from a clock or a random suffix would differ between a
 * crashed run and its rerun — the exact ambiguity the effect sandwich exists to remove. One planId is one job,
 * so one branch. Consumers: `composition/backend-git.ts` (provisions it) and the promote receipt.
 */
export function jobBranch(planId: string): string {
  return `espec-job-${planId}`;
}

/**
 * `initial()` is materialized only when the member is absent: the `commitPlan` verb passes the plan as the seed and
 * stamps the real `jobTaskId` and clock values in that same commit, so no stored member ever carries this
 * placeholder. The sentinel deliberately violates `PlanSeed` (empty summary, no steps) — it is never admitted,
 * only read as "no such plan".
 */
const UNSTAMPED_JOB_TASK: TaskId = 0 as TaskId;

/**
 * The seed a read passes when an absent plan is an error, never a plan: `initial()` fills the content from it and
 * leaves `jobTaskId` unstamped, so `isUncommittedPlan()` recognises the placeholder. Shared by the admission verbs
 * and the supervisor so "no such plan" is one sentinel, not one per reader.
 */
export const ABSENT_PLAN_SEED: PlanContent = { summary: "", steps: [] };

/** Whether a read member was never committed: only `commitPlan` stamps `jobTaskId`, so the placeholder means absent. */
export function isUncommittedPlan(value: Pick<PlanDocValue, "jobTaskId">): boolean {
  return (value.jobTaskId as number) === (UNSTAMPED_JOB_TASK as number);
}

export const PlanDoc = defineDocFamily<PlanDocValue, PlanContent>({
  kind: "espec.plan",
  version: 1,
  scope: "session",
  family: true,
  initial: (plan) => ({ plan, planDigest: "", jobTaskId: UNSTAMPED_JOB_TASK, createdAt: 0, amendedAt: 0 }),
  // Plans change rarely; a full base every 64 deltas keeps replay bounded without extra writes.
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});
