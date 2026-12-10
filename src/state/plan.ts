/**
 * PlanDoc — the admitted plan as data: its pi-schema seed, the planId-keyed family, and the pure `jobBranch` naming
 * rule that PROMOTE depends on being derived from the planId alone.
 */
import { defineDocFamily, type TaskId } from "@earendil-works/pi-durable";
import { arr, compile, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";

/**
 * The workspace backends a plan may name. Only `host` is implemented in the MVP; the other tiers are vocabulary the
 * seed accepts so a plan written today stays readable, while admission refuses them until their backend exists.
 */
export const WORKSPACE_BACKENDS = ["host", "sbx", "sbx-detached", "remote"] as const;

/** One concrete change GREEN must make, with the files it expects to touch. */
const PlanStepSeed = obj({
  action: str({ minLength: 1, description: "One concrete change the GREEN phase must make." }),
  files: opt(arr(str({ minLength: 1, description: "Repository-relative path the step touches." }))),
});

/** One step of the plan, as admitted. */
export type PlanStep = Static<typeof PlanStepSeed>;

/**
 * One evidence check PROVE runs in the phase workspace, and how it joins the others: `failFast` stops its group at
 * the first failure, `allSettled` (the admission default) always accumulates.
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
 * Where the job's work happens: the backend that provisions it and the landing branch it targets. Both are frozen
 * into the `JobTask` input at admission, so a running job cannot change its isolation tier or target.
 */
const PlanWorkspaceSeed = obj({
  backend: opt(oneOf(WORKSPACE_BACKENDS, { description: "Isolation tier; the MVP admits only `host`." })),
  target: str({ minLength: 1, description: "The landing branch the job promotes into, for example `main`." }),
});

/** The plan's workspace declaration, as admitted. */
export type PlanWorkspace = Static<typeof PlanWorkspaceSeed>;

/**
 * The minimal executable plan, validated at admission. Objects are closed, so an unknown field is a rejection;
 * evolving this shape is a contract decision for every stored member (document `version` + `migrate`).
 */
export const PlanSeed = obj({
  summary: str({ minLength: 1, description: "What the plan achieves, in one paragraph." }),
  steps: arr(PlanStepSeed, { minItems: 1, description: "The change, in order; a plan with no step is not a plan." }),
  /** How the plan's tests are run; RED's capture check reads it, and a plan without one fails closed. */
  capture: opt(
    obj({
      command: str({ minLength: 1, description: "The test command RED's capture check runs, for example `pnpm test`." }),
    }),
  ),
  /** The evidence suite PROVE runs; a plan that declares none is proved by one check re-running the capture command. */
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
   * The sha-256 of `plan`, written by the commit that wrote the content: composition owns the one hasher, but the
   * spec gate must record a digest of the bytes it froze (rule 3).
   */
  planDigest: string;
  /** The supervisor task admitted with this plan; the signal index for every plan gate. */
  jobTaskId: TaskId;
  createdAt: number;
  amendedAt: number;
};

/**
 * The branch the job's worktrees hang off, a pure function of the planId: a name from a clock or a random suffix
 * would differ between a crashed run and its rerun.
 */
export function jobBranch(planId: string): string {
  return `espec-job-${planId}`;
}

/**
 * `initial()` is materialized only when the member is absent: the `commitPlan` verb passes the plan as the seed and
 * stamps the real `jobTaskId` in that same commit, so the placeholder is never stored. It deliberately violates
 * `PlanSeed` — it is never admitted, only read as "no such plan".
 */
const UNSTAMPED_JOB_TASK: TaskId = 0 as TaskId;

/**
 * The seed a read passes when an absent plan is an error, never a plan: shared by the admission verbs and the
 * supervisor so "no such plan" is one sentinel.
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
