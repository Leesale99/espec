/**
 * The phase suites' test-local admission of a plan: the workflow registry a suite installs, and a hand-written copy of
 * the `commitPlan` commit the controller owns.
 *
 * Why: the phase-slice suites drive one job's gates, spawns and parks directly (`harness.signal`, a test-local
 * admission), which keeps each slice about the engine rather than about the composition root; the machine has its own
 * suites (`tests/composition.test.ts`, `tests/spec-gate-freeze.test.ts`) that drive the real verbs. This admission is the
 * *same* commit R-7.2 specifies, in the same order: validate the seed before any write, create the job
 * (`background: true`, the sanctioned anchor), stamp `PlanDoc` with the new `jobTaskId` and the clock, and append the
 * `PlanEvent`. Migrating these suites onto the controller is not Phase 7's scope, so the helper stays until that
 * migration lands; `src/` never depends on it.
 * Depends on: the state barrel (`PlanDoc`, `PlanEvent`, `SandboxDoc`, the seed validator, the `JobBackend` port), the
 * composition digest (the same hash the spec-gate freeze records), the workflow barrel (`createWorkflowTasks`,
 * `JobInput`), the context barrel (the plan sections and the RED/GREEN role packs), and the fake backend helper. Consumers: the phase suites. `sandboxEnv` below is the phase suites' local copy of
 * `composition/environment.ts`; `tests/composition.test.ts` asserts the production callback.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	createRegistry,
	defineExtension,
	type Conversation,
	type HarnessOptions,
	type Registry,
	type TaskId,
} from "@earendil-works/pi-durable";
import { GreenRolePack, RedRolePack, createEspecContext } from "../../src/context/index.ts";
import { planDigest } from "../../src/composition/plan-digest.ts";
import {
	PlanDoc,
	PlanEvent,
	PlanSeedValidator,
	SandboxDoc,
	type JobBackend,
	type PlanContent,
} from "../../src/state/index.ts";
import { createWorkflowTasks, type JobInput, type JobTaskToken } from "../../src/workflow/index.ts";
import { testBackend } from "./backend.ts";

/** The default planId the Phase-2 suites admit; a new suite passes its own to `workflowRegistry`. */
export const DEFAULT_PLAN_ID = "cache-2026";

/**
 * The job token the module-level `commitPlan` uses when a suite passes none.
 *
 * Built lazily and once: `testBackend()` allocates a temporary directory, and importing this helper must not create
 * one. Tokens resolve by kind, so this default still finds the registry's own backend-bound `JobTask`.
 */
let defaultJobTask: JobTaskToken | undefined;
function defaultJobTaskToken(): JobTaskToken {
	defaultJobTask ??= createWorkflowTasks(testBackend()).JobTask;
	return defaultJobTask;
}

/** What a suite supplies to build the registry: its plan's context extension and the job backend under test. */
export type WorkflowRegistryOptions = {
	planId?: string;
	/** The job backend the task tree is assembled around (D23); required, so no helper default allocates a workspace. */
	backend: JobBackend;
};

/**
 * Every workflow task definition plus the plan's context extension and the RED and GREEN role packs: what a suite opens
 * its Harness with. The tasks are assembled around `backend` (RED and GREEN are backend-parameterized, D23), and the
 * context extension is installed under its deterministic per-plan name so a phase conversation's selected extensions
 * resolve.
 */
export function workflowRegistry(options: WorkflowRegistryOptions): Registry {
	const planId = options.planId ?? DEFAULT_PLAN_ID;
	const tasks = createWorkflowTasks(options.backend);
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
	registry.install(createEspecContext(planId));
	registry.install(RedRolePack);
	registry.install(GreenRolePack);
	return registry;
}

/**
 * The phase suites' environment callback: a conversation's committed `SandboxDoc` resolves through the job backend.
 * Production wires `composition/environment.ts`; the copy keeps these suites independent of the machine.
 */
export function sandboxEnv(backend: JobBackend): NonNullable<HarnessOptions["env"]> {
	return async (target, context) => {
		const sandbox = await target.read.snapshot(SandboxDoc, target.conversationId, context);
		if (sandbox?.ref === null || sandbox?.ref === undefined) return undefined;
		return backend.envFor(sandbox.ref);
	};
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
	/** The Harness clock, so the plan's stamps agree with the engine's. */
	now: () => number;
	/** The job token to create; default is the lazily built module-level token, which resolves by kind in any registry. */
	jobTask?: JobTaskToken;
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
	};
	const jobTaskId = await input.root.commit(async (tx) => {
		const created = await tx.createTask(input.jobTask ?? defaultJobTaskToken(), jobInput, {
			ownership: { kind: "conversation" },
			background: true,
		});
		const doc = await tx.doc(PlanDoc, input.planId, plan);
		// Same commit, same bytes: the digest the spec-gate freeze records is the document's own (R-7.6).
		doc.planDigest = planDigest(plan);
		doc.jobTaskId = created;
		doc.createdAt = at;
		doc.amendedAt = at;
		await tx.appendEntry(PlanEvent, input.root.id, { data: { planId: input.planId, event: "committed", at } });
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
	// A failing suite is RED's expected evidence; PROVE's single check must then pass in the fake union directory, so
	// both commands are node invocations rather than a real toolchain (the git suites run the real ones).
	capture: { command: "node -e \"process.exit(1)\"" },
	prove: [{ name: "typecheck", command: "node -e \"process.exit(0)\"" }],
	workspace: { backend: "host", target: "main" },
};
