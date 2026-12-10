/**
 * The Workflow zone's public surface, and the only way into `src/workflow/`.
 *
 * What: the durable task tree — the job supervisor, the phase tasks (red, green, prove), promote, and the evidence
 * checks under `checks/` — expressed in pi-durable's task DSL, plus the gate and park key helpers the controller verbs
 * derive their signal addresses with, and `createWorkflowTasks(backend)`, the one place a host assembles the tree around
 * its job backend (D23: RED's, GREEN's and PROVE's definitions are backend-parameterized).
 * Why: the RED/GREEN/PROVE loop is engine code, not a prompt, so its spawn/join decisions, gates, and parks live here
 * and nowhere else. This barrel is how composition sees them: the task tokens a registry installs, the `JobInput`
 * admission freezes, and exactly the key derivation the Phase-7 verbs need (R-7.5) — `gateEntryKey`/`nextEntry` for
 * `approve`/`promote`, `humanKey`/`retryKey` for `intervene`/`retry` — so a sleeping gate or park and the verb that
 * answers it compute one address from one committed receipt. The spawn/join/park helpers stay private: nothing outside
 * this zone may make a job wait.
 * Consumers: composition (the registry and the verbs) and the guard suite that asserts the zone's boundaries.
 */
import type { JobBackend } from "../state/index.ts";
import { createJobTask, type JobTaskToken } from "./job.ts";
import { createRedTask, type RedTaskToken } from "./red.ts";
import { createGreenTask, type GreenTaskToken } from "./green.ts";
import { createProveTask, type ProveTaskToken } from "./prove.ts";
import { createPromoteTask, type PromoteTaskToken } from "./promote.ts";
import { CaptureTask, CommandCheckTask } from "./checks/index.ts";

/** The task tokens one job backend binds: the supervisor and every child it may spawn. */
export type WorkflowTasks = {
	JobTask: JobTaskToken;
	RedTask: RedTaskToken;
	GreenTask: GreenTaskToken;
	ProveTask: ProveTaskToken;
	PromoteTask: PromoteTaskToken;
	CaptureTask: typeof CaptureTask;
	CommandCheckTask: typeof CommandCheckTask;
};

/** Assemble the workflow tree for one host-injected job backend: what a registry installs. */
export function createWorkflowTasks(backend: JobBackend): WorkflowTasks {
	const RedTask = createRedTask(backend);
	const GreenTask = createGreenTask(backend);
	const ProveTask = createProveTask(backend);
	const PromoteTask = createPromoteTask(backend);
	return {
		JobTask: createJobTask(RedTask, GreenTask, ProveTask, PromoteTask),
		RedTask,
		GreenTask,
		ProveTask,
		PromoteTask,
		CaptureTask,
		CommandCheckTask,
	};
}

export { createJobTask, type JobInput, type JobTaskToken } from "./job.ts";
export { createRedTask, RED_ATTEMPT_BUDGET, redPrompt, type RedInput, type RedResult, type RedTaskToken } from "./red.ts";
export {
	createGreenTask,
	GREEN_ATTEMPT_BUDGET,
	greenPrompt,
	type GreenInput,
	type GreenResult,
	type GreenTaskToken,
} from "./green.ts";
export { createProveTask, type ProveCheckpoint, type ProveInput, type ProveResult, type ProveTaskToken } from "./prove.ts";
export {
	createPromoteTask,
	type PromoteAbortResult,
	type PromoteEffectStatus,
	type PromoteInput,
	type PromoteLanded,
	type PromoteResult,
	type PromoteTaskToken,
	type PromoteUnsatisfied,
	type PromoteVerification,
} from "./promote.ts";
export { gateEntryKey, humanKey, nextEntry, retryKey } from "./needs-human.ts";
export {
	CaptureTask,
	CommandCheckTask,
	type CaptureInput,
	type CommandCheckTaskInput,
} from "./checks/index.ts";
