/**
 * The dashboard projection: deterministic text from committed snapshots, with no writes and no gate logic.
 *
 * Why: a client displays gate state and tells the human which verb to run; it never runs one (AGENTS.md ownership
 * rule 7, decision D5). Rendering is a pure function of `DashboardSnapshot` and the verb names the source exposes,
 * so the same committed state always produces the same text — a projection of durable facts, not a chat transcript.
 * The phase path is the contract's loop line with the current phase bracketed, and a parked job always ends with
 * the verbs that would move it: one for each gate, and both park exits (`intervene | retry`) for `needs-human`.
 *
 * Depends on: `boundary.ts` types only. Consumers: `main.ts`, `index.ts`, and tests.
 */
import type {
  DashboardSnapshot,
  DashboardVerb,
  JobSummary,
  JobTaskFact,
} from "./boundary.ts";

/** The loop's linear phases, in order; `needs-human` is a side exit rendered beside them. */
const PHASE_PATH = ["plan-gate", "red", "spec-gate", "green", "prove", "promote-gate", "promote", "terminal"] as const;

/**
 * The verbs that unpark a job: one per gate, and both exits of a `needs-human` park — a human instruction or a
 * retry. Empty while the job is working or done.
 */
function waitingVerbs(phase: JobSummary["phase"]): readonly DashboardVerb[] {
  switch (phase) {
    case "plan-gate":
      return ["start"];
    case "spec-gate":
      return ["approve"];
    case "promote-gate":
      return ["promote"];
    case "needs-human":
      return ["intervene", "retry"];
    default:
      return [];
  }
}

/** One ISO timestamp from committed wall-clock milliseconds; absent stamps read `unknown`. */
function at(milliseconds: number): string {
  return milliseconds > 0 ? new Date(milliseconds).toISOString() : "unknown";
}

/** The loop line with the current phase bracketed, e.g. `plan-gate → red → [spec-gate] → … | needs-human`. */
function phasePath(phase: JobSummary["phase"]): string {
  const mark = (candidate: string): string => (candidate === phase ? `[${candidate}]` : candidate);
  return `${PHASE_PATH.map(mark).join(" → ")} | ${mark("needs-human")}`;
}

/** The `needs-human` round, when the job parked there, as a short reason tag. */
function parkTag(job: JobSummary): string {
  if (job.phase !== "needs-human") return "";
  return job.gates.human === null ? " (parked)" : ` (round ${job.gates.human.round})`;
}

/** One line for the job's supervisor: its id and live task-graph fact, or the doc's terminal state. */
function taskLine(job: JobSummary, task: JobTaskFact): string {
  if (task.status === "terminal") return `  job task: ${task.id} (terminal)`;
  if (task.status === "blocked") return `  job task: ${task.id} (blocked: ${task.blocked ?? "unknown"})`;
  const phase = task.phase === undefined ? "" : ` at ${task.phase}`;
  return `  job task: ${task.id} (${task.status}${phase})`;
}

/** One plan's block: plan facts, phase line, receipts, evidence, and the verb it waits on. */
function planBlock(job: JobSummary, verbs: readonly DashboardVerb[]): string[] {
  const lines: string[] = [];
  const outcome = job.outcome === null ? "" : ` (${job.outcome})`;
  lines.push(`plan ${job.planId}`);
  lines.push(`  summary: ${job.summary}`);
  lines.push(`  steps: ${job.steps}`);
  lines.push(`  committed: ${at(job.committedAt)}${job.amendedAt === job.committedAt ? "" : ` (amended ${at(job.amendedAt)})`}`);
  lines.push(taskLine(job, job.task));
  lines.push(`  phase: ${job.phase}${outcome}${parkTag(job)}`);
  lines.push(`  path: ${phasePath(job.phase)}`);

  const approval =
    job.gates.specApproval === null ? "none" : job.gates.specApproval.approved ? "approved" : "rejected";
  lines.push(
    `  gates: start=${job.gates.start === null ? "no" : "yes"} approve=${approval} promote=${
      job.gates.promote === null ? "no" : "yes"
    } human=${job.gates.human === null ? "none" : `round ${job.gates.human.round}`}`,
  );

  lines.push(
    job.approvedPlan === null
      ? "  approved plan: none"
      : `  approved plan: frozen (${job.approvedPlan.steps} steps) ${at(job.approvedPlan.at)}`,
  );
  lines.push(
    `  attempts: red=${job.attempts.red} green=${job.attempts.green} prove=${job.attempts.prove}`,
  );

  if (job.runs.length === 0) {
    lines.push("  runs: none");
  } else {
    const runs = job.runs.map((run) => {
      const conversation = run.conversationId === undefined ? "?" : String(run.conversationId);
      const request = run.requestId === undefined ? "?" : run.requestId;
      const ended = run.endedAt === undefined ? "" : ` ended=${at(run.endedAt)}`;
      return `${run.phase}#${run.attempt} (conversation ${conversation}, requestId ${request})${ended}`;
    });
    lines.push(`  runs: ${runs.join("; ")}`);
  }

  lines.push(
    job.proof === null
      ? "  proof: none"
      : `  proof: ${job.proof.verdict} (attempt ${job.proof.attempt}, ${job.proof.checks} check${
          job.proof.checks === 1 ? "" : "s"
        }) ${at(job.proof.at)}`,
  );
  if (job.promotion !== null) {
    const rerun = job.promotion.alreadyDone ? " (already applied)" : "";
    lines.push(
      `  promotion: ${job.promotion.commit} ${job.promotion.branch} → ${job.promotion.target}${rerun}`,
    );
  }

  const waiting = waitingVerbs(job.phase).map((verb) => (verbs.includes(verb) ? verb : `${verb} (not exposed)`));
  if (waiting.length > 0) {
    lines.push(`  waiting on verb: ${waiting.join(" | ")}`);
  }
  return lines;
}

/**
 * Render one dashboard. The same snapshot (same committed state) and same verb list produce identical text,
 * byte for byte: plans are ordered by planId and every value comes from committed documents.
 */
export function renderDashboard(snapshot: DashboardSnapshot, verbs: readonly DashboardVerb[]): string {
  const plans = [...snapshot.plans].sort((left, right) =>
    left.planId < right.planId ? -1 : left.planId > right.planId ? 1 : 0,
  );
  const backlog = plans.filter((plan) => plan.phase === "plan-gate").length;
  const lines = ["espec dashboard", "", `plans: ${plans.length} (backlog: ${backlog})`];

  if (plans.length === 0) {
    lines.push("", "no committed plans");
    return `${lines.join("\n")}\n`;
  }

  for (const plan of plans) {
    lines.push("", ...planBlock(plan, verbs));
  }
  return `${lines.join("\n")}\n`;
}
