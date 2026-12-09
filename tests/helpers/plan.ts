/**
 * The test-local admission of a plan: the workflow registry a suite installs, and the one commit that mirrors the
 * `commitPlan` verb the controller will own in Phase 7.
 *
 * Why: nothing admits plans yet — the controller is Phase 7 — but the supervisor's gates, spawns and parks can only be
 * driven from an admitted job, so the suite needs exactly one hand-written admission. It is deliberately the *same*
 * commit R-7.2 specifies, in the same order: validate the seed before any write, then in one root commit create the job
 * (`background: true`, the sanctioned anchor that keeps the job tree out of the root conversation's lifecycle), stamp
 * `PlanDoc` with the new `jobTaskId` and the clock, and append the `PlanEvent`. When the controller lands, this file is
 * deleted and nothing in `src/` changes. It lives in `tests/` precisely so `background: true` appears nowhere in `src/`
 * (guard rule 11 asserts that).
 * Depends on: the state barrel (`PlanDoc`, `PlanEvent`, the seed validator) and the workflow barrel (`JobTask`, its
 * siblings for the registry, and `JobInput`). Consumers: `tests/workflow-loop.test.ts`, `tests/deadline.test.ts`, and
 * later suites that need an admitted job.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	createRegistry,
	defineExtension,
	type Conversation,
	type Registry,
	type TaskId,
} from "@earendil-works/pi-durable";
import { PlanDoc, PlanEvent, PlanSeedValidator, type PlanContent } from "../../src/state/index.ts";
import {
	GreenTask,
	JobTask,
	ProveTask,
	PromoteTask,
	RedTask,
	type JobInput,
} from "../../src/workflow/index.ts";

/** Every workflow task definition, installed under one extension: what a suite opens its Harness with. */
export function workflowRegistry(): Registry {
	const registry = createRegistry();
	registry.install(
		defineExtension({ name: "espec", tasks: [JobTask, RedTask, GreenTask, ProveTask, PromoteTask] }),
	);
	return registry;
}

/** A seed the admission validator refused: the typed error the Phase-7 verb throws, in test-local form. */
export class PlanSeedRejected extends Error {
	readonly errors: readonly unknown[];

	constructor(planId: string, errors: readonly unknown[]) {
		super(`plan ${planId} was not admitted: ${JSON.stringify(errors)}`);
		this.name = "PlanSeedRejected";
		this.errors = errors;
	}
}

/** What `commitPlan` needs: the root conversation that owns the job, the id, the seed, and the clock. */
export type CommitPlanInput = {
	/** The session's root conversation: the transaction's bound conversation, so the job is its own anchor. */
	root: Conversation;
	planId: string;
	/** The unvalidated seed; validation happens before the first write. */
	plan: unknown;
	/** The host gate policy snapshotted into the job (Z2), when a suite wants deadlines. */
	gateTimeoutMs?: number;
	/** The Harness clock, so the plan's stamps agree with the engine's. */
	now: () => number;
};

/**
 * Admit one plan: validate, then one commit that creates the job, stamps the plan document and journals the event.
 *
 * The whole commit is atomic, so a refused seed leaves nothing behind — no plan document, no job, no entry.
 */
export async function commitPlan(input: CommitPlanInput): Promise<{ jobTaskId: TaskId }> {
	const validated = PlanSeedValidator.validate(input.plan);
	if (!validated.ok) throw new PlanSeedRejected(input.planId, validated.errors);
	const plan: PlanContent = validated.value;
	const at = input.now();
	const jobInput: JobInput = {
		planId: input.planId,
		...(plan.capture === undefined ? {} : { capture: plan.capture }),
		...(plan.prove === undefined ? {} : { prove: plan.prove }),
		...(plan.workspace === undefined ? {} : { workspace: plan.workspace }),
		...(input.gateTimeoutMs === undefined ? {} : { gateTimeoutMs: input.gateTimeoutMs }),
	};
	const jobTaskId = await input.root.commit(async (tx) => {
		const created = await tx.createTask(JobTask, jobInput, {
			ownership: { kind: "conversation" },
			background: true,
		});
		const doc = await tx.doc(PlanDoc, input.planId, plan);
		doc.jobTaskId = created;
		doc.createdAt = at;
		doc.amendedAt = at;
		await tx.appendEntry(PlanEvent, input.root.id, { planId: input.planId, event: "committed", at });
		return created;
	}, BACKGROUND_CONTEXT);
	return { jobTaskId };
}

/** The one plan a suite admits, in the shape the seed accepts: a summary, steps, a capture command, and a workspace. */
export const PLAN: PlanContent = {
	summary: "Add a last-write-wins cache to the session store and prove it with the suite.",
	steps: [
		{ action: "Add the cache module with an injectable clock.", files: ["src/session/cache.ts"] },
		{ action: "Wire the cache into the session store.", files: ["src/session/store.ts"] },
	],
	capture: { command: "pnpm test -- tests/session" },
	prove: [{ name: "typecheck", command: "pnpm typecheck" }],
	workspace: { backend: "host", target: "main" },
};
