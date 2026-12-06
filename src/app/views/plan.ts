/**
 * The plan view (MVP.md §9): the main screen. It renders the planning
 * conversation, the committed `Plan`, and — when a live job is at
 * `awaiting_spec` — the spec gate with the captured commit and spec paths the
 * operator reads before `/approve`.
 *
 * Plain-value component in the style of `DashboardView`: the constructor takes
 * data, setters replace data and invalidate, and no model or workflow call ever
 * happens inside the view.
 */
import type { Component } from "@earendil-works/pi-tui";
import { truncateToWidth } from "@earendil-works/pi-tui";

import type { Job, Plan } from "../../domain/models.ts";
import type { Phase } from "../../domain/phase.ts";

/** One transcript turn in the plan conversation. */
export interface PlanTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** The spec gate shown when the live job waits for a human approval. */
export interface PlanGate {
  readonly jobId: string;
  readonly phase: Phase;
  readonly attemptTaskId?: string;
  readonly capturedOid?: string;
  readonly specPaths: readonly string[];
}

/** The latest attempt, or undefined when the job has none. */
export function latestPlanAttempt(job: Job): Job["attempts"][number] | undefined {
  return job.attempts.length === 0 ? undefined : job.attempts[job.attempts.length - 1];
}

/** The latest attempt of one stage, or undefined when the job has none. */
export function latestStageAttempt(
  job: Job,
  stage: Job["attempts"][number]["stage"],
): Job["attempts"][number] | undefined {
  return job.attempts.filter((attempt) => attempt.stage === stage).at(-1);
}

/**
 * Project a live job into the gate data the view renders. Only `awaiting_spec`
 * is a spec gate; every other phase has no approval subject to show. The gate
 * names the latest RED attempt, which is the key `/approve` delivers to.
 */
export function planGate(job: Job | undefined, specPaths: readonly string[]): PlanGate | undefined {
  if (job === undefined || job.phase !== "awaiting_spec") return undefined;
  const attempt = latestStageAttempt(job, "red");
  return {
    jobId: job.jobId,
    phase: job.phase,
    ...(attempt?.taskId === undefined ? {} : { attemptTaskId: attempt.taskId }),
    ...(attempt?.capturedOid === undefined ? {} : { capturedOid: attempt.capturedOid }),
    specPaths: [...specPaths],
  };
}

/**
 * The one-line recovery hint carried by a parked job's reason, or undefined.
 * The workflow owns the text; the view only surfaces it when the job is parked.
 */
export function planRecovery(job: Job | undefined): string | undefined {
  if (job === undefined || job.phase !== "needs_human" || job.reason === undefined) return undefined;
  const marker = "recovery: ";
  const index = job.reason.indexOf(marker);
  return index === -1 ? undefined : job.reason.slice(index);
}

export interface PlanViewOptions {
  readonly initialTurns?: readonly PlanTurn[];
  readonly initialPlan?: Plan;
  readonly initialGate?: PlanGate;
  readonly initialRecovery?: string;
  readonly title?: string;
}

/** The plan screen: conversation, committed record, and the spec gate. */
export class PlanView implements Component {
  private turns: readonly PlanTurn[];
  private plan: Plan | undefined;
  private gate: PlanGate | undefined;
  private recovery: string | undefined;
  private notice: string | undefined;
  private readonly title: string;

  constructor(options: PlanViewOptions = {}) {
    this.turns = options.initialTurns ?? [];
    this.plan = options.initialPlan;
    this.gate = options.initialGate;
    this.recovery = options.initialRecovery;
    this.title = options.title ?? "espec · plan";
  }

  setTurns(turns: readonly PlanTurn[]): void {
    this.turns = [...turns];
  }

  getTurns(): readonly PlanTurn[] {
    return this.turns;
  }

  setPlan(plan: Plan | undefined): void {
    this.plan = plan;
  }

  getPlan(): Plan | undefined {
    return this.plan;
  }

  setGate(gate: PlanGate | undefined): void {
    this.gate = gate;
  }

  getGate(): PlanGate | undefined {
    return this.gate;
  }

  setRecovery(recovery: string | undefined): void {
    this.recovery = recovery;
  }

  getRecovery(): string | undefined {
    return this.recovery;
  }

  setNotice(notice: string | undefined): void {
    this.notice = notice;
  }

  invalidate(): void {
    // No cached render state.
  }

  render(width: number): readonly string[] {
    const lines: string[] = [this.title];

    lines.push("", "planning conversation");
    if (this.turns.length === 0) {
      lines.push("  (no turns yet)");
    } else {
      for (const turn of this.turns) {
        const label = turn.role === "user" ? "operator" : "agent";
        const body = turn.text.split("\n");
        lines.push(`  ${label}: ${body[0] ?? ""}`);
        for (const line of body.slice(1)) lines.push(`    ${line}`);
      }
    }

    lines.push("", "committed plan");
    if (this.plan === undefined) {
      lines.push("  (none) — /commit plan <goal ...>");
    } else {
      lines.push(`  goal: ${this.plan.goal}`);
      lines.push(`  planId: ${this.plan.planId} · rev ${this.plan.rev}`);
      for (const line of this.plan.body.split("\n")) lines.push(`  ${line}`);
    }

    if (this.gate !== undefined) {
      lines.push("", `spec gate · ${this.gate.jobId} · ${this.gate.phase}`);
      if (this.gate.attemptTaskId !== undefined) {
        lines.push(`  attempt: ${this.gate.attemptTaskId}`);
      }
      lines.push(`  spec commit: ${this.gate.capturedOid ?? "(not captured)"}`);
      lines.push(`  spec paths: ${this.gate.specPaths.join(", ")}`);
      if (this.gate.capturedOid !== undefined) {
        lines.push(`  approve: /approve ${this.gate.capturedOid}`);
      }
    }

    if (this.recovery !== undefined) lines.push("", this.recovery);
    if (this.notice !== undefined) lines.push("", this.notice);

    return lines.map((line) => truncateToWidth(line, Math.max(1, width)));
  }
}
