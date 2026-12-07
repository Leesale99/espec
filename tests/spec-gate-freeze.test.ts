/**
 * The spec gate's freeze is one commit: the plan it reads and the plan it stores are the same commit's view.
 *
 * Why: approval used to read PlanDoc outside the freezing commit, so an `amendPlan` landing between that read and
 * the commit could freeze a plan the human never approved (and an approval racing a plan commit could freeze nothing
 * at all). This drives the real `spec-gate` phase handler with a fake runtime whose commit lands an amendment
 * *before* running the handler's callback and whose out-of-commit `snapshot()` still returns the stale plan: the
 * frozen value proves which read the handler actually used.
 *
 * Depends on: the workflow barrel's `JobTask` (the phase handler is the unit under test), the state vocabulary, and
 * the installed pi-durable 1.8.0 types. Tests may reach a definition's phase map deliberately.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { NextTaskState } from "@earendil-works/pi-durable";
import { JobTask, type JobCheckpoint, type JobInput, type JobResult } from "../src/workflow/index.ts";
import {
  ABSENT_PLAN_SEED,
  JobDoc,
  PlanDoc,
  planSignalKey,
  type JobDocValue,
  type PlanContent,
} from "../src/state/index.ts";

const planId = "plan-freeze";

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [{ action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] }],
  capture: { command: "pnpm test" },
};

/** The amendment a concurrent `amendPlan` commits while the approval is in flight. */
const AMENDED: PlanContent = { ...PLAN, summary: "Amended while the approval was in flight." };

/** The real phase handler under test; the task definition is the workflow's, not a stand-in. */
const specGate = JobTask.definition.phases["spec-gate"];
type GateTask = Parameters<typeof specGate>[0];
type GateRuntime = Parameters<typeof specGate>[1];

/** What one driven approval did, so the test can assert on the commit instead of on engine internals. */
type Driven = {
  readonly job: JobDocValue;
  readonly commits: number;
  /** Reads of PlanDoc that happened outside the freezing commit. The fix requires zero. */
  readonly outOfCommitPlanReads: number;
  readonly state: NextTaskState<JobCheckpoint, JobResult> | undefined;
};

/**
 * Drive the approval. `plan` undefined means the member was never committed: the suite returns the family's
 * placeholder value, exactly as `tx.doc()` on an absent member does.
 */
async function driveApproval(plan: PlanContent | undefined): Promise<Driven> {
  const committed: JobDocValue = {
    phase: "spec-gate",
    gates: {},
    approvedPlan: null,
    runs: [],
    attempts: { red: 1, green: 0, prove: 0 },
    outcome: null,
  };
  const store = { plan: PLAN };
  let commits = 0;
  let outOfCommitPlanReads = 0;
  let state: NextTaskState<JobCheckpoint, JobResult> | undefined;

  // The transaction a real commit hands the callback; family reads use the seed only for an absent member.
  const tx = {
    doc: async (token: { definition: { kind: string } }) => {
      if (token.definition.kind === PlanDoc.definition.kind) {
        return plan === undefined
          ? { plan: ABSENT_PLAN_SEED, jobTaskId: 0, createdAt: 0, amendedAt: 0 }
          : { plan: store.plan, jobTaskId: 1, createdAt: 1, amendedAt: 1 };
      }
      return committed;
    },
  };

  const runtime = {
    now: () => 99,
    readSignal: async () => ({ kind: "value", value: { approved: true } }),
    // The phase's non-materializing read: a JobDoc snapshot for the gate's entry count (no committed receipt means
    // entry 1), and the racy PlanDoc answer the fix removes, which the freezing commit must not use.
    snapshot: async (token: { definition: { kind: string } }) => {
      if (token.definition.kind === JobDoc.definition.kind) {
        return { ...committed, gates: {} };
      }
      outOfCommitPlanReads += 1;
      return plan === undefined
        ? undefined
        : { plan: PLAN, jobTaskId: 1, createdAt: 1, amendedAt: 1 };
    },
    commit: async (change: (tx: unknown, current: unknown) => NextTaskState<JobCheckpoint, JobResult> | undefined | Promise<NextTaskState<JobCheckpoint, JobResult> | undefined>) => {
      commits += 1;
      // A concurrent `amendPlan` wins the race to the line: this commit's callback sees the amended document.
      store.plan = AMENDED;
      state = await change(tx, {});
    },
  };

  const task = {
    id: 1,
    input: { planId } as JobInput,
    state: { wake: { reason: "signal" }, checkpoint: { phase: "spec-gate" } },
  };

  await specGate(task as unknown as GateTask, runtime as unknown as GateRuntime, BACKGROUND_CONTEXT);
  return { job: committed, commits, outOfCommitPlanReads, state };
}

test("the spec gate freezes the plan its committing transaction reads", async () => {
  const driven = await driveApproval(PLAN);

  assert.equal(driven.outOfCommitPlanReads, 0, "no PlanDoc read happens outside the freezing commit");
  assert.equal(driven.commits, 1, "reading the plan and freezing it are one commit");
  assert.deepEqual(
    driven.job.approvedPlan?.plan,
    AMENDED,
    "the frozen plan is the one the commit saw, not a read that an amendment overtook",
  );
  assert.equal(driven.job.approvedPlan?.key, planSignalKey(planId));
  assert.equal(driven.job.approvedPlan?.at, 99, "the freeze is stamped by the phase's own clock");
  assert.equal(driven.job.gates.specApproval?.approved, true);
  assert.equal(driven.job.phase, "green");
  assert.deepEqual(driven.state, { status: "running", checkpoint: { phase: "green" } });
});

test("the spec gate refuses to freeze a plan document that was never committed", async () => {
  await assert.rejects(
    driveApproval(undefined),
    /plan plan-freeze is missing/,
    "an absent plan is a typed failure, never an empty plan frozen on the human's behalf",
  );
});
