/**
 * The plan-commit authority (MVP.md §1, §6, §11): `workflow/plan.ts` owns the
 * `Plan` identity/revision policy and the durable write, and takes goal and body
 * from whatever client asks. These tests assert the record, not the caller.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { openStore, type Store } from "../src/runtime/store/index.ts";
import { commitPlan, newPlanId } from "../src/workflow/plan.ts";
import { tempProject } from "./helpers/project.ts";

async function openPlanStore(t: TestContext): Promise<{ dir: string; store: Store }> {
  const dir = tempProject(t);
  const store = await openStore({ projectDir: dir });
  t.after(async () => {
    await store.close().catch(() => undefined);
  });
  return { dir, store };
}

test("commitPlan writes a rev 1 record readable back through the store", async (t) => {
  const { store } = await openPlanStore(t);

  const plan = await commitPlan(
    store,
    { goal: "ship the plan gate", body: "user: plan it\n\nassistant: here" },
    { newPlanId: () => "plan-fixed", now: () => new Date("2024-02-03T04:05:06.000Z") },
  );

  assert.deepEqual(plan, {
    planId: "plan-fixed",
    rev: 1,
    goal: "ship the plan gate",
    body: "user: plan it\n\nassistant: here",
    createdAt: "2024-02-03T04:05:06.000Z",
  });
  assert.deepEqual(await store.getPlan("plan-fixed"), plan);
  assert.deepEqual(await store.latestPlan(), plan);
  assert.deepEqual(await store.listPlans(), [plan]);
});

test("commitPlan stores goal and body verbatim, whitespace included", async (t) => {
  const { store } = await openPlanStore(t);
  const goal = "  odd   goal\twith spaces  ";
  const body = "line one\n\n\n  line\tthree  ";

  const plan = await commitPlan(store, { goal, body }, { newPlanId: () => "plan-verbatim" });

  const stored = await store.getPlan("plan-verbatim");
  assert.ok(stored !== undefined);
  assert.equal(stored.goal, goal);
  assert.equal(stored.body, body);
  assert.equal(stored.rev, 1);
});

test("commitPlan uses the default id and clock when no seam is injected", async (t) => {
  const { store } = await openPlanStore(t);
  const before = Date.now();

  const plan = await commitPlan(store, { goal: "defaults", body: "defaults" });

  assert.match(plan.planId, /^plan-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(plan.rev, 1);
  assert.ok(Date.parse(plan.createdAt) >= before - 1_000, "createdAt is an ISO timestamp from now");
  assert.ok(Date.parse(plan.createdAt) <= Date.now() + 1_000);
});

test("two commits create distinct plans and the latest is the second", async (t) => {
  const { store } = await openPlanStore(t);
  const ids = ["plan-a", "plan-b"];
  let next = 0;

  const first = await commitPlan(store, { goal: "first", body: "first" }, { newPlanId: () => ids[next++] ?? "" });
  const second = await commitPlan(store, { goal: "second", body: "second" }, { newPlanId: () => ids[next++] ?? "" });

  assert.notEqual(first.planId, second.planId);
  assert.deepEqual(
    (await store.listPlans()).map((plan) => plan.planId),
    ["plan-a", "plan-b"],
  );
  assert.equal((await store.latestPlan())?.planId, "plan-b");
});

test("newPlanId mints plan-<uuid> ids", () => {
  const first = newPlanId();
  const second = newPlanId();
  assert.match(first, /^plan-[0-9a-f-]{36}$/);
  assert.notEqual(first, second);
});
