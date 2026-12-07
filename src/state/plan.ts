/**
 * PlanDoc — the committed plan and the planId → jobTaskId index.
 *
 * Why: a plan is admitted once, as data, by the `commitPlan` verb, and everything after it
 * (signals, gate receipts, phase context) resolves through the planId key. The plan content is
 * typed by a pi-schema seed so admission validates it mechanically instead of trusting prose.
 *
 * Depends on: pi-durable's document DSL and pi-schema only. Consumers: the controller verbs
 * (sole writers), the JobTask (reads the plan to open the red phase), phase sections (render the
 * plan), and UI watchers.
 */
import { arr, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineDocFamily, type TaskId } from "@earendil-works/pi-durable";

/**
 * One evidence check PROVE runs in the phase workspace, and how it joins the others.
 *
 * Why: the plan, not the workflow, says what proof the work owes (build, tests, lint, diff, ...). `mode`
 * decides composition (decision D6): `failFast` stops the rest of the fail-fast group at the first failure,
 * while `allSettled` evidence is independent and always accumulates.
 */
const ProveCheckSeed = obj({
  name: str({ description: "Check name, for example `build`, `tests`, or `lint`." }),
  command: str({ description: "The exact command the check runs in the phase workspace." }),
  mode: opt(
    oneOf(["failFast", "allSettled"], {
      description: "Join mode; `allSettled` (the default) accumulates independent evidence, `failFast` short-circuits.",
    }),
  ),
});

/** One plan-declared evidence check, as admitted. */
export type PlanProveCheck = Static<typeof ProveCheckSeed>;

/**
 * The minimal executable plan, validated at admission. Evolving this shape is a contract
 * decision (document version + `migrate`), not an incidental edit.
 */
export const PlanSeed = obj({
  summary: str({ description: "What the plan achieves, in one paragraph." }),
  steps: arr(
    obj({
      action: str({ description: "One concrete change the GREEN phase must make." }),
      files: opt(arr(str({ description: "Repository-relative path the step touches." }))),
    }),
  ),
  /**
   * How the plan's tests are run. RED's capture check is the gate evidence, so the command travels
   * with the plan instead of being guessed by the workflow; a plan without one cannot reach RED.
   */
  capture: opt(
    obj({
      command: str({ description: "The test command RED's capture check runs, for example `pnpm test`." }),
      failurePattern: opt(str({ description: "Line pattern marking a failing test; the check defaults to TAP." })),
    }),
  ),
  /**
   * The evidence suite PROVE runs in the phase workspace. Additive: a plan that declares none is proved by a
   * single check re-running the capture command, so every admitted plan still gets a proof.
   */
  prove: opt(arr(ProveCheckSeed, { description: "Evidence checks PROVE runs, in plan order." })),
  /** The worktree path the job's phase conversations run in. The sandbox carries the exact ref. */
  workspace: opt(str({ description: "Repository-relative or absolute path of the worktree the plan works in." })),
});

/** The plan content type: exactly what the seed accepts. */
export type PlanContent = Static<typeof PlanSeed>;

/** One plan member, keyed by planId. */
export type PlanDocValue = {
  plan: PlanContent;
  /** The supervisor task admitted with this plan; the signal index for every plan gate. */
  jobTaskId: TaskId;
  createdAt: number;
  amendedAt: number;
};

/**
 * `initial()` is materialized only when the member is absent: the `commitPlan` verb passes the
 * plan as the seed and stamps the real `jobTaskId` and clock values in that same commit, so no
 * stored member ever carries this placeholder.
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
  initial: (plan) => ({ plan, jobTaskId: UNSTAMPED_JOB_TASK, createdAt: 0, amendedAt: 0 }),
  // Plans change rarely; a full base every 64 deltas keeps replay bounded without extra writes.
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});
