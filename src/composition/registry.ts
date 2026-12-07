/**
 * Registry assembly: the fixed workflow task set and the agent-shape extensions installed by name.
 *
 * Why: stored agents and task records select code by name, so the registry must hold exactly the definitions
 * the workflow and context zones export — and the per-plan context extension must exist before the task that
 * selects it runs. A reopened session installs the context of every already-admitted plan from the plan
 * documents, because the registry is process state while the plan is durable state.
 *
 * Depends on: pi-durable's registry and storage scan, the workflow, context, and state barrels.
 * Consumers: `main.ts` only; the controller installs a plan's context at admission through the callback below.
 */
import {
  createRegistry,
  type Cursor,
  type Registry,
  type Storage,
} from "@earendil-works/pi-durable";
import { GreenRolePack, RedRolePack, createEspecContext } from "../context/index.ts";
import { PlanDoc } from "../state/index.ts";
import { CaptureTask, CommandCheckTask, GreenTask, JobTask, PromoteTask, ProveTask, RedTask } from "../workflow/index.ts";

/** The storage API's context parameter, named once so this module imports no Chord type. */
type Context = Parameters<Storage["close"]>[0];

/** Page size of the plan scan; plans are few, so one page usually ends it. */
const PLAN_SCAN_LIMIT = 64;

/**
 * Build the registry every machine shares: one extension carries the task definitions, the role packs are
 * installed once, and plan contexts are added by `installPlanContext()`.
 */
export function createEspecRegistry(): Registry {
  const registry = createRegistry();
  registry.install({
    name: "espec.workflow",
    tasks: [JobTask, RedTask, GreenTask, ProveTask, PromoteTask, CaptureTask, CommandCheckTask],
  });
  registry.install(RedRolePack);
  registry.install(GreenRolePack);
  return registry;
}

/** Install (or replace in place) the context projection for one plan. Safe to call more than once. */
export function installPlanContext(registry: Registry, planId: string): void {
  registry.install(createEspecContext(planId));
}

/**
 * Install the context of every committed plan, so a reopened session can still configure a phase conversation
 * for a plan admitted by an earlier process. Scans the durable plan family directly: the registry is built
 * before any Harness exists, and only plan keys are needed.
 */
export async function installExistingPlans(
  registry: Registry,
  storage: Storage,
  context: Context,
): Promise<void> {
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind: PlanDoc.definition.kind },
      PLAN_SCAN_LIMIT,
      cursor,
      context,
    );
    for (const record of page.items) {
      if (record.key !== undefined) installPlanContext(registry, record.key);
    }
    cursor = page.next;
  } while (cursor !== undefined);
}
