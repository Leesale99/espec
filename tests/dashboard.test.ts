import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AttentionBell,
  DashboardView,
  attentionBanner,
  formatJobRow,
  jobDetailLines,
  latestAttempt,
} from "../src/app/views/dashboard.ts";
import { PHASES } from "../src/domain/phase.ts";
import { makeFakeJob, makeFakePlan } from "./helpers/fakeJob.ts";

const ATTENTION = new Set(["awaiting_spec", "needs_human", "proved"]);

test("a job row is jobId · phase · attempts", () => {
  const job = makeFakeJob({
    jobId: "job-42",
    phase: "awaiting_spec",
    attempts: [
      { taskId: "a", stage: "red", dir: ".espec/work/job-42/a" },
      { taskId: "b", stage: "red", dir: ".espec/work/job-42/b" },
    ],
  });

  assert.equal(formatJobRow(job), "job-42 · awaiting_spec · 2");
  assert.equal(latestAttempt(job)?.taskId, "b");
  assert.equal(latestAttempt(makeFakeJob({ attempts: [] })), undefined);
});

test("the attention banner uses exactly the needsHuman phases", () => {
  for (const phase of PHASES) {
    const banner = attentionBanner([makeFakeJob({ phase })]);
    if (ATTENTION.has(phase)) {
      assert.ok(banner !== undefined, `${phase} must produce a banner`);
      assert.match(banner, /job-1/);
      assert.match(banner, new RegExp(phase));
    } else {
      assert.equal(banner, undefined, `${phase} must not produce a banner`);
    }
  }

  assert.equal(attentionBanner([]), undefined);
  const many = attentionBanner([
    makeFakeJob({ jobId: "job-1", phase: "needs_human" }),
    makeFakeJob({ jobId: "job-2", phase: "proved" }),
    makeFakeJob({ jobId: "job-3", phase: "red" }),
  ]);
  assert.match(many ?? "", /2 jobs/);
  assert.match(many ?? "", /job-1, job-2/);
});

test("the detail pane renders plan goal, baseline, latest dir, note, reason, proof", () => {
  const plan = makeFakePlan({ goal: "ship the M0 dashboard" });
  const job = makeFakeJob(
    {
      phase: "needs_human",
      note: "looked at the failing check",
      reason: "checks.red exited 1",
      baselineOid: "a".repeat(40),
      attempts: [{ taskId: "a2", stage: "green", dir: ".espec/work/job-1/a2" }],
    },
    plan,
  );

  const lines = jobDetailLines({ job, plan }).join("\n");
  assert.match(lines, /ship the M0 dashboard/);
  assert.match(lines, new RegExp("a".repeat(40)));
  assert.match(lines, /\.espec\/work\/job-1\/a2/);
  assert.match(lines, /note: looked at the failing check/);
  assert.match(lines, /reason: checks\.red exited 1/);
  assert.match(lines, /proof: none/);

  // No plan doc: the pane falls back to the plan reference rather than inventing a goal.
  const noPlan = jobDetailLines({ job: makeFakeJob({ planId: "plan-9", rev: 3 }) }).join("\n");
  assert.match(noPlan, /plan-9 rev 3/);
});

test("the bell rings on a new attention state and debounces in memory", () => {
  let now = 0;
  const bell = new AttentionBell(() => now, 5_000);

  assert.equal(bell.update(undefined), false);
  assert.equal(bell.update("attention: job-1 is awaiting_spec"), true);
  assert.equal(bell.update("attention: job-1 is awaiting_spec"), false);
  assert.equal(bell.update(undefined), false);

  now = 1_000;
  assert.equal(bell.update("attention: job-2 is proved"), false, "debounced");

  now = 6_000;
  assert.equal(bell.update("attention: job-3 is needs_human"), true);
});

test("the dashboard redraws rows and rings once for an attention transition", () => {
  let rings = 0;
  const dashboard = new DashboardView({ bell: () => rings++ });
  assert.deepEqual(dashboard.getRows(), []);

  const red = makeFakeJob({ jobId: "job-1", phase: "red" });
  dashboard.setRows([{ job: red, plan: makeFakePlan() }]);
  assert.equal(rings, 0);
  assert.match(dashboard.render(80).join("\n"), /job-1 · red · 1/);

  dashboard.setRows([{ job: makeFakeJob({ jobId: "job-1", phase: "awaiting_spec" }), plan: makeFakePlan() }]);
  assert.equal(rings, 1);
  const rendered = dashboard.render(80).join("\n");
  assert.match(rendered, /attention: job-1 is awaiting_spec/);
  assert.match(rendered, /job-1 · awaiting_spec · 1/);

  // A same-state refresh is not a transition.
  dashboard.setRows([{ job: makeFakeJob({ jobId: "job-1", phase: "awaiting_spec" }), plan: makeFakePlan() }]);
  assert.equal(rings, 1);
});

test("the dashboard selection moves and the detail pane follows the selected job", () => {
  const first = makeFakeJob({ jobId: "job-1", phase: "red" });
  const second = makeFakeJob({ jobId: "job-2", phase: "needs_human", reason: "checks.red failed" });
  const dashboard = new DashboardView({
    initialRows: [
      { job: first, plan: makeFakePlan({ planId: "plan-1" }) },
      { job: second, plan: makeFakePlan({ planId: "plan-2", goal: "the second plan" }) },
    ],
  });

  assert.equal(dashboard.selectedIndex(), 0);
  assert.equal(dashboard.selectedRow()?.job.jobId, "job-1");

  dashboard.moveSelection(1);
  assert.equal(dashboard.selectedIndex(), 1);
  assert.equal(dashboard.selectedRow()?.job.jobId, "job-2");
  const rendered = dashboard.render(100).join("\n");
  assert.match(rendered, /^> job-2 · needs_human · 1$/m);
  assert.match(rendered, /^job job-2$/m);
  assert.match(rendered, /the second plan/);
  assert.match(rendered, /reason: checks\.red failed/);

  dashboard.moveSelection(99);
  assert.equal(dashboard.selectedIndex(), 1, "selection clamps at the last row");
  dashboard.moveSelection(-99);
  assert.equal(dashboard.selectedIndex(), 0, "selection clamps at the first row");
  dashboard.select(1);
  assert.equal(dashboard.selectedIndex(), 1);
});
