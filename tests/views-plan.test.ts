import assert from "node:assert/strict";
import { test } from "node:test";

import { PlanView, planGate, type PlanTurn } from "../src/app/views/plan.ts";
import type { Plan } from "../src/domain/models.ts";
import { makeFakeJob, makeFakePlan } from "./helpers/fakeJob.ts";

const PLAN: Plan = {
  planId: "plan-7",
  rev: 1,
  goal: "ship the M1 loop",
  body: "operator: write the specs\n\nagent: here is the plan",
  createdAt: "2024-01-02T03:04:05.000Z",
};

const TURNS: PlanTurn[] = [
  { role: "user", text: "write the specs" },
  { role: "assistant", text: "here is the plan\nwith two lines" },
];

test("the plan view renders the conversation and the committed plan", () => {
  const view = new PlanView({ initialTurns: TURNS, initialPlan: PLAN, title: "espec · plan" });
  const rendered = view.render(120).join("\n");

  assert.match(rendered, /^espec · plan/m);
  assert.match(rendered, /planning conversation/);
  assert.match(rendered, /operator: write the specs/);
  assert.match(rendered, /agent: here is the plan/);
  assert.match(rendered, /with two lines/);
  assert.match(rendered, /committed plan/);
  assert.match(rendered, /goal: ship the M1 loop/);
  assert.match(rendered, /planId: plan-7 · rev 1/);
  assert.match(rendered, /operator: write the specs/);
});

test("an empty plan view offers the plan command and no gate", () => {
  const view = new PlanView();
  const rendered = view.render(80).join("\n");

  assert.match(rendered, /\(no turns yet\)/);
  assert.match(rendered, /\(none\) — \/commit plan <goal \.\.\.>/);
  assert.doesNotMatch(rendered, /spec gate/);
});

test("the awaiting_spec gate renders capturedOid and specPaths", () => {
  const job = makeFakeJob({
    jobId: "job-gate",
    phase: "awaiting_spec",
    attempts: [
      {
        taskId: "attempt-9",
        stage: "red",
        dir: ".espec/work/job-gate/red-1",
        capturedOid: "a".repeat(40),
        captureAt: "2024-01-01T00:00:00.000Z",
      },
    ],
  });
  const gate = planGate(job, ["spec/", "tests/spec/"]);
  assert.ok(gate !== undefined);

  const view = new PlanView({ initialTurns: TURNS, initialPlan: PLAN, initialGate: gate });
  const rendered = view.render(120).join("\n");

  assert.match(rendered, /spec gate · job-gate · awaiting_spec/);
  assert.doesNotMatch(rendered, /verify report/);
  assert.match(rendered, new RegExp(`spec commit: ${"a".repeat(40)}`));
  assert.match(rendered, /spec paths: spec\/, tests\/spec\//);
  assert.match(rendered, new RegExp(`/approve ${"a".repeat(40)}`));
});

test("only awaiting_spec has a spec gate", () => {
  for (const phase of ["red", "needs_human", "green", "proving", "proved", "done", "aborted"] as const) {
    assert.equal(planGate(makeFakeJob({ phase }), ["spec/"]), undefined, `${phase} must not show a gate`);
  }
  assert.equal(planGate(undefined, ["spec/"]), undefined);
});

test("the view is plain-value: setters replace data and render from it only", () => {
  const view = new PlanView();
  view.setTurns([{ role: "user", text: "one" }]);
  view.setPlan(PLAN);
  view.setGate(planGate(makeFakeJob({ phase: "awaiting_spec" }), ["spec/"]));
  view.setNotice("notice line");

  assert.deepEqual(view.getTurns(), [{ role: "user", text: "one" }]);
  assert.deepEqual(view.getPlan(), PLAN);
  assert.equal(view.getGate()?.jobId, "job-1");

  view.setTurns([]);
  view.setPlan(undefined);
  view.setGate(undefined);
  view.setNotice(undefined);
  const rendered = view.render(80).join("\n");
  assert.match(rendered, /\(no turns yet\)/);
  assert.match(rendered, /\(none\)/);
  assert.doesNotMatch(rendered, /notice line/);
});

test("the plan view never imports a model or workflow module", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/app/views/plan.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /execution\/agent/);
  assert.doesNotMatch(source, /workflow\//);
  assert.doesNotMatch(source, /operations\//);
  assert.doesNotMatch(source, /git\//);
  assert.doesNotMatch(source, /\bsubmit\s*\(/);
});
