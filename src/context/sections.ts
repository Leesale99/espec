/**
 * The `espec-context` extension: the committed-document projection every phase request is built from.
 *
 * Why: a phase conversation is fresh and owns no history (decision D1), so the plan and the job's
 * receipts reach it only as sections rendered from `PlanDoc`/`JobDoc` by plan key — same documents,
 * same render, same prompt. Once the spec gate has frozen a plan (decision D4) the job document's
 * `approvedPlan` wins over the plan document, so a running phase cannot be steered by a later
 * `amendPlan`. Nothing here reads a conversation, an entry, or a clock: the render is a pure
 * function of two committed documents.
 *
 * The same resolution is exported twice for the agent shape that is not a section: `activePlan()` is the
 * "frozen plan wins" rule `run_tests` reads its command from, and `planIdOfAgent()` lets a tool find the plan its
 * conversation renders without a model-supplied key.
 *
 * Depends on: pi-durable's extension/section DSL and the state barrel's vocabulary.
 * Consumers: the phase tasks configure their conversation with `createEspecContext(planId)`; the
 * composition root installs the same instance in the registry, because a stored agent selects
 * extensions by name and the code is resolved from the registry snapshot; `run-tests.ts` reads through both
 * helpers.
 */
import { defineExtension, section, type DocumentReader, type Extension, type PromptSection } from "@earendil-works/pi-durable";
import { JobDoc, PlanDoc, type JobDocValue, type PlanContent } from "../state/index.ts";

/** The agent-shape name prefix that carries a planId; `planIdOfAgent()` reads it back. */
const CONTEXT_EXTENSION_PREFIX = "espec-context";

/**
 * The extension name of the context projection for one plan. The planId is part of the name because
 * a registry resolves one installed instance per name: two admitted plans in one session must not
 * shadow each other's sections.
 */
export function contextExtensionName(planId: string): string {
  return `${CONTEXT_EXTENSION_PREFIX}:${planId}`;
}

/**
 * The planId a conversation's selected context extension renders. A tool needs the plan it is projecting, and the
 * model must not supply it: the key comes from the agent shape the phase task configured, not from arguments.
 */
export function planIdOfAgent(agent: { readonly extensions: readonly { readonly name: string }[] }): string | undefined {
  const prefix = `${CONTEXT_EXTENSION_PREFIX}:`;
  for (const extension of agent.extensions) {
    if (extension.name.startsWith(prefix)) return extension.name.slice(prefix.length);
  }
  return undefined;
}

/** The invocation context a section render or a tool call is handed (pi-durable's not-re-exported `Context`). */
type ReadContext = Parameters<PromptSection["render"]>[1];

/** The plan a phase works from: the approved plan once the spec gate froze it, else the plan document. */
export type ActivePlan = {
  readonly plan: PlanContent;
  /** The spec-gate key it was frozen under; `undefined` before approval, when `PlanDoc` is still authoritative. */
  readonly frozenUnder: string | undefined;
};

/**
 * Resolve the plan one phase reads, from committed documents only. The approved plan wins because the spec gate
 * froze it verbatim (decision D4): an amendment after approval must not reach a running job's sections or tools.
 */
export async function activePlan(
  read: DocumentReader,
  planId: string,
  context: ReadContext,
): Promise<ActivePlan | undefined> {
  const job = await read.snapshot(JobDoc, planId, context);
  const approved = job?.approvedPlan;
  if (approved !== undefined && approved !== null) {
    return { plan: approved.plan, frozenUnder: approved.key };
  }
  const plan = await read.snapshot(PlanDoc, planId, context);
  return plan === undefined ? undefined : { plan: plan.plan, frozenUnder: undefined };
}

/** A receipt as the prompt shows it: who decided, under which deterministic key, never a timestamp. */
function receipt(name: string, value: { key: string; by?: string } | undefined): string {
  if (value === undefined) return `${name}: pending`;
  const by = value.by === undefined ? "" : ` by ${value.by}`;
  return `${name}: decided under key ${value.key}${by}`;
}

/** The plan text every phase reads: summary and numbered steps, in document order. */
function renderPlan(plan: PlanContent, heading: string): string {
  const steps = plan.steps.map((step, index) => {
    const files = step.files === undefined || step.files.length === 0 ? "" : ` (files: ${step.files.join(", ")})`;
    return `${index + 1}. ${step.action}${files}`;
  });
  return [heading, `Summary: ${plan.summary}`, "Steps:", ...steps].join("\n");
}

/** The job's receipts as text: phase, gates, frozen plan state, attempt counters, and conversation runs. */
function renderJob(planId: string, job: JobDocValue): string {
  const gateLines = [
    receipt("start", job.gates.start),
    receipt("spec approval", job.gates.specApproval),
    receipt("promote", job.gates.promote),
    receipt("human intervention", job.gates.human),
  ];
  const runs = job.runs.map((run) => {
    const ended = run.endedAt === undefined ? "running" : "ended";
    return `- ${run.phase} attempt ${run.attempt}: ${ended}`;
  });
  return [
    `Job ${planId} — phase ${job.phase}`,
    ...gateLines,
    `Approved plan: ${job.approvedPlan === null ? "not frozen yet" : `frozen under key ${job.approvedPlan.key}`}`,
    `Attempts: red ${job.attempts.red}, green ${job.attempts.green}, prove ${job.attempts.prove}`,
    ...(runs.length === 0 ? ["Runs: none"] : ["Runs:", ...runs]),
    `Outcome: ${job.outcome ?? "none"}`,
  ].join("\n");
}

/**
 * Build the context extension for one plan. Both sections are rendered from the committed documents
 * on every request; a phase therefore sees an amended plan document, or a mid-flight gate receipt,
 * the moment the supervisor commits it — and never a discussion about it.
 */
export function createEspecContext(planId: string): Extension {
  return defineExtension({
    name: contextExtensionName(planId),
    sections: [
      section("espec-plan", async (input, context) => {
        const active = await activePlan(input.read, planId, context);
        if (active === undefined) return undefined;
        const heading =
          active.frozenUnder === undefined
            ? `Plan ${planId} — committed plan (not yet approved)`
            : `Plan ${planId} — frozen verbatim at spec approval (key ${active.frozenUnder})`;
        return renderPlan(active.plan, heading);
      }),
      section("espec-job", async (input, context) => {
        const job = await input.read.snapshot(JobDoc, planId, context);
        return job === undefined ? undefined : renderJob(planId, job);
      }),
    ],
  });
}
