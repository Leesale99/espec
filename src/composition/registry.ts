/**
 * The registry — every task definition, the RED and GREEN role packs, and one context extension per admitted plan.
 *
 * What: `createEspecRegistry(backend)` assembles the process state a `Harness` opens with: one `espec` extension
 * carrying the seven backend-bound workflow tasks (`createWorkflowTasks(backend)`), the two role packs, and — through
 * `admit(planId)` — the per-plan context extension whose sections render that plan's committed documents.
 * `reinstall(harness, context)` pages through the root conversation's `PlanEvent` entries and admits every plan the
 * session ever admitted, so a reopened process resolves a parked job's context extension before any scheduling runs.
 * Why: the registry is process state and plans are durable, so the durable side is the source of truth on open — a
 * restart must reinstall what a parked job's conversations select by their deterministic extension name, and nothing in
 * the open path may run workflow code or enable scheduling to discover it. The event scan is the session's own index
 * (the Harness exposes no cross-family document scan), exactly as reconciliation reads it.
 * Depends on: pi-durable's registry and extension DSL, the workflow barrel (`createWorkflowTasks`), the context barrel
 * (the per-plan context, the role packs), and the state barrel (`PlanEvent`). Consumers: `composition/main.ts` and
 * `composition/controller.ts` (which admits a plan's context as part of admission).
 */
import { createRegistry, defineExtension, type Cursor, type Harness, type Registry } from "@earendil-works/pi-durable";
import { GreenRolePack, RedRolePack, createEspecContext } from "../context/index.ts";
import { PlanEvent, type JobBackend } from "../state/index.ts";
import { createWorkflowTasks, type WorkflowTasks } from "../workflow/index.ts";
import type { ReconcileContext } from "./reconcile.ts";

/** Page size for the root-entry scan; one page is enough for a session, and the loop is the real bound. */
const PAGE_LIMIT = 200;

/** The process state a machine opens with, plus the two operations that keep it in step with the durable session. */
export type EspecRegistry = {
	/** The registry handed to `Harness.open`. */
	readonly registry: Registry;
	/** The backend-bound task tokens, so admission creates exactly the job definition the registry installed. */
	readonly tasks: WorkflowTasks;
	/** Install one plan's context extension (idempotent by its deterministic name); called at admission. */
	admit(planId: string): void;
	/** Reinstall the context extension of every plan the root's `PlanEvent` entries name; returns those planIds. */
	reinstall(harness: Harness, context: ReconcileContext): Promise<readonly string[]>;
};

/** Assemble the registry around one host-injected job backend (D23). */
export function createEspecRegistry(backend: JobBackend): EspecRegistry {
	const tasks = createWorkflowTasks(backend);
	const registry = createRegistry();
	registry.install(
		defineExtension({
			name: "espec",
			tasks: [
				tasks.JobTask,
				tasks.RedTask,
				tasks.GreenTask,
				tasks.ProveTask,
				tasks.PromoteTask,
				tasks.CaptureTask,
				tasks.CommandCheckTask,
			],
		}),
	);
	registry.install(RedRolePack);
	registry.install(GreenRolePack);

	const admitted = new Set<string>();
	function admit(planId: string): void {
		if (admitted.has(planId)) return;
		admitted.add(planId);
		registry.install(createEspecContext(planId));
	}

	async function reinstall(harness: Harness, context: ReconcileContext): Promise<readonly string[]> {
		const root = await harness.root(context);
		const planIds = new Set<string>();
		let cursor: Cursor | undefined;
		do {
			const page = await root.entries({ order: "ascending" }, PAGE_LIMIT, cursor, context);
			for (const entry of page.items) {
				if (PlanEvent.is(entry)) planIds.add(entry.data.planId);
			}
			cursor = page.next;
		} while (cursor !== undefined);
		for (const planId of planIds) admit(planId);
		return [...planIds];
	}

	return { registry, tasks, admit, reinstall };
}
