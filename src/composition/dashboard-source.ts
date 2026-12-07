/**
 * The dashboard adapter: composition turns the open machine's watches into the UI zone's plain boundary.
 *
 * Why: only composition may touch the Harness and storage, while the dashboard must receive plain snapshots and a
 * tick subscription and nothing else (AGENTS.md ownership rule 7, decision D5). This file is the whole crossing: it
 * scans committed plans, reads `observeDoc`/`observeTaskGraph` snapshots, converts them to `JobSummary` values, and
 * exposes the controller's verb *names*. No watch handle, document reference, Harness, or verb method leaves here,
 * so the UI cannot read engine internals or write anything.
 *
 * The verb list is checked against `keyof Controller` at compile time: a verb added to the controller without being
 * named here fails `pnpm typecheck`, and a name the controller does not own fails too.
 *
 * Depends on: pi-durable's observation surface, the state barrel's doc families and value types, `main.ts` for the
 * machine handle, `controller.ts` for the verb type, and the UI barrel's boundary types. Consumers: `index.ts`.
 */
import type {
  JsonObject,
  Observation,
  Observer,
  Storage,
  TaskGraph,
  TaskGraphNode,
} from "@earendil-works/pi-durable";
import {
  JobDoc,
  PlanDoc,
  ProofDoc,
  type JobDocValue,
  type JobPhase,
  type PlanDocValue,
  type ProofDocValue,
} from "../state/index.ts";
import type {
  DashboardSnapshot,
  DashboardSource,
  DashboardVerb,
  GateSummary,
  JobSummary,
  JobTaskFact,
} from "../ui/index.ts";
import type { Controller } from "./controller.ts";
import type { EspecMachine } from "./main.ts";

/** The pi-durable context parameter, named once so this module imports no Chord type. */
type RunContext = Parameters<Storage["close"]>[0];

/** The live task-graph state of one job, flattened; a terminal task leaves the graph, so the doc supplies that. */
type GraphNode = TaskGraphNode | undefined;

/** Page size of the plan scan; plans are few, so one page usually ends it. */
const PLAN_SCAN_LIMIT = 64;

/** Compile-time equality of two string unions, used for the verb-set assertion below. */
type SameVerbSet<Left extends string, Right extends string> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : never
  : never;

/** Compile-time: the UI's verb names are exactly the controller's verbs, in both directions. */
const VERBS_MATCH_CONTROLLER: SameVerbSet<DashboardVerb, keyof Controller> = true;
void VERBS_MATCH_CONTROLLER;

/** The receipts of one JobDoc, narrowed to plain values. Absent receipts read `null`. */
function gateSummary(gates: JobDocValue["gates"]): GateSummary {
  const start = gates.start;
  const approval = gates.specApproval;
  const promote = gates.promote;
  const human = gates.human;
  return {
    start: start === undefined ? null : { ...(start.by === undefined ? {} : { by: start.by }), at: start.at },
    specApproval:
      approval === undefined
        ? null
        : {
            approved: approval.approved,
            ...(approval.note === undefined ? {} : { note: approval.note }),
            at: approval.at,
          },
    promote: promote === undefined ? null : { at: promote.at },
    human: human === undefined ? null : { round: human.round ?? 0, at: human.at },
  };
}

/** The job's supervisor as live task-graph facts; a terminal task is absent from the graph, so the phase says so. */
function taskFact(id: number, phase: JobPhase, node: GraphNode): JobTaskFact {
  if (node === undefined) {
    return { id, status: phase === "terminal" ? "terminal" : "pending" };
  }
  if (node.blocked !== undefined) {
    return { id, status: "blocked", blocked: node.blocked };
  }
  const phaseName = "phase" in node.state ? node.state.phase : undefined;
  return { id, status: node.state.status, ...(phaseName === undefined ? {} : { phase: phaseName }) };
}

/** The proof verdict, preferring the supervisor's joined receipt and falling back to a not-yet-joined ProofDoc. */
function proofSummary(job: JobDocValue | undefined, proof: ProofDocValue | undefined): JobSummary["proof"] {
  const receipt = job?.proof;
  if (receipt !== undefined) {
    return { verdict: receipt.verdict, attempt: receipt.attempt, checks: receipt.checks, at: receipt.at };
  }
  const verdict = proof?.verdict;
  if (verdict === null || verdict === undefined) return null;
  const checks = proof?.checks.filter((check) => check.attempt === verdict.attempt).length ?? 0;
  return { verdict: verdict.verdict, attempt: verdict.attempt, checks, at: verdict.at };
}

/** One plan member plus whatever its job, proof, and live task committed, as one plain value. */
function jobSummary(
  planId: string,
  plan: PlanDocValue,
  job: JobDocValue | undefined,
  proof: ProofDocValue | undefined,
  node: GraphNode,
): JobSummary {
  const phase = job?.phase ?? "plan-gate";
  const approvedPlan = job?.approvedPlan;
  return {
    planId,
    summary: plan.plan.summary,
    steps: plan.plan.steps.length,
    committedAt: plan.createdAt,
    amendedAt: plan.amendedAt,
    jobTaskId: plan.jobTaskId as number,
    phase,
    outcome: job?.outcome ?? null,
    gates: gateSummary(job?.gates ?? {}),
    approvedPlan:
      approvedPlan === null || approvedPlan === undefined
        ? null
        : { summary: approvedPlan.plan.summary, steps: approvedPlan.plan.steps.length, at: approvedPlan.at },
    attempts: { ...(job?.attempts ?? { red: 0, green: 0, prove: 0 }) },
    runs: [...(job?.runs ?? [])],
    proof: proofSummary(job, proof),
    promotion:
      job?.promotion === undefined
        ? null
        : {
            commit: job.promotion.commit,
            branch: job.promotion.branch,
            target: job.promotion.target,
            alreadyDone: job.promotion.alreadyDone,
          },
    task: taskFact(plan.jobTaskId as number, phase, node),
  };
}

/** Build the projection source a dashboard may hold: plain snapshots, a tick subscription, and verb names only. */
export function createDashboardSource(machine: EspecMachine, context: RunContext = machine.context): DashboardSource {
  const { harness, storage } = machine;

  /** Every committed plan key, page by page; storage is scanned directly because no family enumerates keys. */
  async function planIds(): Promise<string[]> {
    const ids: string[] = [];
    let cursor: Parameters<Storage["scanDocuments"]>[2];
    do {
      const page = await storage.scanDocuments(
        { scope: { kind: "session" }, at: "current", kind: PlanDoc.definition.kind },
        PLAN_SCAN_LIMIT,
        cursor,
        context,
      );
      for (const record of page.items) {
        if (record.key !== undefined) ids.push(record.key);
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return ids;
  }

  /** One document's committed value through `observeDoc`, attached and dropped immediately: a read, not a witness. */
  async function docNow<T extends JsonObject>(
    attach: (observer: Observer<Readonly<T>>) => Promise<Observation<Readonly<T>> | undefined>,
  ): Promise<Readonly<T> | undefined> {
    const observation = await attach({ advance() {}, end() {} });
    if (observation === undefined) return undefined;
    try {
      return observation.value;
    } finally {
      observation.detach();
    }
  }

  /** The live task graph as one observation, attached and dropped immediately. */
  async function graphNow(): Promise<TaskGraph> {
    const observation = await harness.observeTaskGraph({ advance() {}, end() {} }, context);
    try {
      return observation.value;
    } finally {
      observation.detach();
    }
  }

  async function snapshot(): Promise<DashboardSnapshot> {
    const ids = await planIds();
    const graph = await graphNow();
    const plans: JobSummary[] = [];
    for (const planId of ids) {
      const [plan, job, proof] = await Promise.all([
        docNow<PlanDocValue>((observer) => harness.observeDoc(PlanDoc, planId, observer, context)),
        docNow<JobDocValue>((observer) => harness.observeDoc(JobDoc, planId, observer, context)),
        docNow<ProofDocValue>((observer) => harness.observeDoc(ProofDoc, planId, observer, context)),
      ]);
      if (plan === undefined) continue;
      plans.push(jobSummary(planId, plan, job, proof, graph.tasks[String(plan.jobTaskId)]));
    }
    // Sorting by planId makes the projection independent of storage page order.
    plans.sort((left, right) => (left.planId < right.planId ? -1 : left.planId > right.planId ? 1 : 0));
    return { plans };
  }

  function subscribe(listener: () => void): () => void {
    let active = true;
    let scheduled = false;
    const detachers: Array<() => void> = [];

    /** Coalesce a burst of commits into one listener call, never synchronous with the engine's own dispatch. */
    const ping = (): void => {
      if (!active || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (active) listener();
      });
    };

    // Every stored commit publishes here, so plan admission/amendment, job receipts, and proof writes all tick.
    // The observer contract forbids Session calls in `advance`; `ping` only schedules a microtask.
    detachers.push(
      (() => {
        const commits = harness.observeCommits({
          advance() {
            ping();
          },
          end() {
            ping();
          },
        });
        return () => commits.detach();
      })(),
    );
    // The graph also advances outside a commit when a task's blocked reason changes; those matter to the display.
    void harness
      .observeTaskGraph(
        {
          advance() {
            ping();
          },
          end() {
            ping();
          },
        },
        context,
      )
      .then((observation) => {
        if (!active) {
          observation.detach();
          return;
        }
        detachers.push(() => observation.detach());
        ping();
      })
      .catch(() => undefined);

    return () => {
      active = false;
      for (const detach of detachers) detach();
      detachers.length = 0;
    };
  }

  return { verbs: Object.keys(machine.controller) as readonly DashboardVerb[], snapshot, subscribe };
}
