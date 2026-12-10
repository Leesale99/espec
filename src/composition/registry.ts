/**
 * The registry — every task definition, the RED and GREEN role packs, and one context extension per admitted plan.
 * The registry is process state while plans are durable, so `reinstall` rebuilds it from the root's `PlanEvent`
 * entries on open, before anything schedules.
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
