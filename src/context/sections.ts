/**
 * The phase prompt sections — `espec-plan` and `espec-job` — rendered from committed documents by planId.
 *
 * What: `createEspecContext(planId)` returns the per-plan extension that carries the two sections; each render reads the
 * committed `PlanDoc` (or the frozen `JobDoc.approvedPlan`, which wins once the spec gate freezes one) and the committed
 * `JobDoc`, and renders deterministic text. `activePlan()` is the one reader the role packs and tools share, and
 * `planIdOfAgent()` recovers the planId from the selected context extension's deterministic name.
 * Why: an agent gets what the documents say, never a transcript (rule 6). Rendering only committed values means the same
 * documents produce the same section bytes, so a prompt is reproducible after a crash; the section is also where a
 * later `amendPlan` cannot change a job that already froze its plan. The extension name is the planId carrier because
 * `PromptInput` exposes only the conversation, its agent and a `DocumentReader` — the agent's selected extension is the
 * one durable fact that names the plan without inventing a second document family.
 * Depends on: the state barrel (`PlanDoc`, `JobDoc`, `isUncommittedPlan`, the plan content types) and pi-durable's
 * section/extension DSL. Consumers: the phase task factories (they configure conversations with it), `run-tests.ts`
 * (planId and the active plan), and the guard suite.
 */
import {
	defineExtension,
	section,
	type Agent,
	type DocumentReader,
	type Extension,
	type PromptSection,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
	JobDoc,
	PlanDoc,
	isUncommittedPlan,
	type JobDocValue,
	type PlanContent,
} from "../state/index.ts";

/** The context type a section render and a tool call receive (derived, so this zone imports no chord path). */
export type Context = Parameters<PromptSection["render"]>[1];

/** The prefix of every per-plan context extension's name; the suffix is the planId. */
export const ESPEC_CONTEXT_PREFIX = "espec.context.";

/** The registry name of one plan's context extension: deterministic from the planId alone. */
export function especContextName(planId: string): string {
	return `${ESPEC_CONTEXT_PREFIX}${planId}`;
}

/**
 * The plan a phase works on: the frozen `approvedPlan` when the spec gate has frozen one, otherwise the committed
 * `PlanDoc`. An absent or uncommitted plan is `undefined`, never an invented plan.
 */
export async function activePlan(
	read: DocumentReader,
	planId: string,
	context: Context,
): Promise<PlanContent | undefined> {
	const job = await read.snapshot(JobDoc, planId, context);
	if (job?.approvedPlan !== null && job?.approvedPlan !== undefined) return job.approvedPlan.plan;
	const plan = await read.snapshot(PlanDoc, planId, context);
	if (plan === undefined || isUncommittedPlan(plan)) return undefined;
	return plan.plan;
}

/** The planId a phase conversation belongs to, recovered from its selected context extension; undefined without one. */
export function planIdOfAgent(agent: Agent): string | undefined {
	for (const extension of agent.extensions) {
		if (extension.name.startsWith(ESPEC_CONTEXT_PREFIX)) {
			const planId = extension.name.slice(ESPEC_CONTEXT_PREFIX.length);
			if (planId.length > 0) return planId;
		}
	}
	return undefined;
}

/** One plan's declared content as prompt text: summary, ordered steps, capture command, evidence suite. */
function renderPlan(plan: PlanContent): string {
	const lines = [plan.summary, "", "Steps:"];
	plan.steps.forEach((step, index) => {
		const files = step.files === undefined || step.files.length === 0 ? "" : ` (${step.files.join(", ")})`;
		lines.push(`${index + 1}. ${step.action}${files}`);
	});
	if (plan.capture !== undefined) lines.push("", `Capture command: ${plan.capture.command}`);
	if (plan.prove !== undefined && plan.prove.length > 0) {
		lines.push("", "Evidence checks:");
		for (const check of plan.prove) lines.push(`- ${check.name}: ${check.command}`);
	}
	if (plan.workspace !== undefined) lines.push("", `Landing target: ${plan.workspace.target}`);
	return lines.join("\n");
}

/** The supervisor's committed progress as prompt text: phase, attempts, gate receipts, and a current park. */
function renderJob(job: JobDocValue | undefined): string | undefined {
	if (job === undefined) return undefined;
	const lines = [
		`Phase: ${job.phase}`,
		`Attempts: red ${job.attempts.red}, green ${job.attempts.green}, prove ${job.attempts.prove}`,
	];
	const gates = Object.entries(job.gates)
		.filter((entry): entry is [string, NonNullable<(typeof job.gates)[keyof typeof job.gates]>] => entry[1] !== undefined)
		.map(([gate, receipt]) => `${gate} entry ${receipt.entry} at ${receipt.at}`);
	if (gates.length > 0) lines.push(`Gates: ${gates.join("; ")}`);
	if (job.park !== null) lines.push(`Parked: round ${job.park.round}, from ${job.park.from}, reason ${job.park.reason}`);
	if (job.proof !== undefined) lines.push(`Proof: ${job.proof.verdict} (attempt ${job.proof.attempt})`);
	return lines.join("\n");
}

/**
 * The per-plan context extension: sections that render this plan's committed documents, and the name that tells a
 * consumer which plan this conversation belongs to.
 */
export function createEspecContext(planId: string): Extension {
	return defineExtension<ToolRegistration>({
		name: especContextName(planId),
		sections: [
			section("espec-plan", async (input, context) => {
				const plan = await activePlan(input.read, planId, context);
				return plan === undefined ? undefined : renderPlan(plan);
			}),
			section("espec-job", async (input, context) => {
				const job = await input.read.snapshot(JobDoc, planId, context);
				return renderJob(job);
			}),
		],
	});
}
