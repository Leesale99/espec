/**
 * The plan-commit authority (MVP.md §1, §11): identity and revision policy plus
 * the durable write. This module is the only writer of the `Plan` doc family.
 *
 * A client — the plan view today, a GUI or the main conversation later — hands
 * over the goal and the body it assembled and gets the committed record back.
 * Nothing here knows about conversations, views, turns, jobs, or phases, so every
 * client shares one authority and the UI stays a translator of operator intent.
 */
import { randomUUID } from "node:crypto";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import type { Plan } from "../domain/models.ts";
import { PlanDoc, type Store } from "../runtime/store/index.ts";

/** What a client supplies: the goal, and the body it assembled from its own context. */
export interface PlanCommitInput {
  readonly goal: string;
  readonly body: string;
}

/** Deterministic seams for tests; production uses the defaults. */
export interface PlanCommitOptions {
  readonly newPlanId?: () => string;
  readonly now?: () => Date;
}

/** Default plan ids are `plan-<uuid>`; a test may inject a deterministic factory. */
export function newPlanId(): string {
  return `plan-${randomUUID()}`;
}

/**
 * Build the `Plan` at revision 1 and write it through the harness root commit.
 * Goal and body are stored verbatim: assembling the body is a client concern.
 */
export async function commitPlan(
  store: Store,
  input: PlanCommitInput,
  opts: PlanCommitOptions = {},
): Promise<Plan> {
  const plan: Plan = {
    planId: (opts.newPlanId ?? newPlanId)(),
    rev: 1,
    goal: input.goal,
    body: input.body,
    createdAt: (opts.now ?? (() => new Date()))().toISOString(),
  };

  const root = await store.harness.root(BACKGROUND_CONTEXT);
  await root.commit(async (tx) => {
    const draft = await tx.doc(PlanDoc, plan.planId, plan.planId);
    assignJson(draft, plan);
  }, BACKGROUND_CONTEXT);

  return plan;
}

function assignJson(target: object, value: object): void {
  const record = target as Record<string, unknown>;
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }
}
