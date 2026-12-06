/**
 * The dashboard view (MVP.md §9): one row per job, a detail pane for the
 * selected row, and one attention banner driven by the single `needsHuman`
 * predicate. The bell is a debounced in-memory side effect; it never becomes
 * durable state.
 */
import type { Component } from "@earendil-works/pi-tui";
import { truncateToWidth } from "@earendil-works/pi-tui";

import type { Job, Attempt } from "../../domain/models.ts";
import { needsHuman } from "../../domain/phase.ts";
import type { JobHistoryRow, JobRow } from "../../runtime/store/index.ts";

const DEFAULT_BELL_DEBOUNCE_MS = 5_000;

/** `jobId · phase · attempts` (MVP.md §9). */
export function formatJobRow(job: Job): string {
  return `${job.jobId} · ${job.phase} · ${job.attempts.length}`;
}

/** `jobId · status`, plus the proof when the job produced one. */
export function formatHistoryRow(row: JobHistoryRow): string {
  const base = `${row.jobId} · ${row.status}`;
  return row.proof === undefined ? base : `${base} · proof ${row.proof.proofId} ${row.proof.verdict}`;
}

/** The latest attempt, or undefined when the job has none. */
export function latestAttempt(job: Job): Attempt | undefined {
  return job.attempts.length === 0 ? undefined : job.attempts[job.attempts.length - 1];
}

/**
 * One line naming the jobs whose phase needs a human, or undefined when none do.
 * `needsHuman` is the only entrance to this decision.
 */
export function attentionBanner(jobs: readonly Job[]): string | undefined {
  const waiting = jobs.filter((job) => needsHuman(job.phase));
  if (waiting.length === 0) return undefined;
  if (waiting.length === 1) {
    const job = waiting[0];
    return job === undefined ? undefined : `attention: ${job.jobId} is ${job.phase}`;
  }
  return `attention: ${waiting.length} jobs need a human (${waiting.map((job) => job.jobId).join(", ")})`;
}

/** The detail pane lines for one row; fields with no value are stated honestly. */
export function jobDetailLines(row: JobRow): string[] {
  const { job, plan, proof } = row;
  const attempt = latestAttempt(job);
  const lines = [
    `plan: ${plan === undefined ? `(plan ${job.planId} rev ${job.rev})` : plan.goal}`,
    `planId: ${job.planId} · rev ${job.rev}`,
    `baseline: ${job.baselineOid}`,
    `latest attempt: ${attempt === undefined ? "(none)" : attempt.dir}`,
  ];

  if (job.note !== undefined) lines.push(`note: ${job.note}`);
  if (job.reason !== undefined) lines.push(`reason: ${job.reason}`);
  lines.push(proof === undefined ? "proof: none" : `proof: ${proof.proofId} ${proof.verdict}`);
  return lines;
}

/**
 * Debounces the terminal bell by attention-banner transitions, in memory only.
 * `update()` returns true exactly when the bell should ring.
 */
export class AttentionBell {
  private current: string | undefined;
  private lastRing = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly debounceMs: number;

  constructor(now: () => number = Date.now, debounceMs: number = DEFAULT_BELL_DEBOUNCE_MS) {
    this.now = now;
    this.debounceMs = debounceMs;
  }

  update(banner: string | undefined): boolean {
    if (banner === this.current) return false;
    this.current = banner;
    if (banner === undefined) return false;

    const at = this.now();
    if (at - this.lastRing < this.debounceMs) return false;
    this.lastRing = at;
    return true;
  }
}

export interface DashboardOptions {
  readonly initialRows?: readonly JobRow[];
  readonly initialHistory?: readonly JobHistoryRow[];
  readonly bell?: () => void;
  readonly now?: () => number;
  readonly bellDebounceMs?: number;
  readonly title?: string;
}

/** Alt-screen dashboard component: rows, one attention banner, one detail pane. */
export class DashboardView implements Component {
  private rows: readonly JobRow[];
  private history: readonly JobHistoryRow[];
  private selected = 0;
  private notice: string | undefined;
  private readonly bell: AttentionBell;
  private readonly ring: (() => void) | undefined;
  private readonly title: string;

  constructor(options: DashboardOptions = {}) {
    this.rows = options.initialRows ?? [];
    this.history = options.initialHistory ?? [];
    this.ring = options.bell;
    this.title = options.title ?? "espec · dashboard";
    this.bell = new AttentionBell(options.now, options.bellDebounceMs);
    this.observeAttention();
  }

  setRows(rows: readonly JobRow[]): void {
    this.rows = rows;
    if (this.selected >= rows.length) this.selected = Math.max(0, rows.length - 1);
    this.observeAttention();
  }

  getRows(): readonly JobRow[] {
    return this.rows;
  }

  setHistory(rows: readonly JobHistoryRow[]): void {
    this.history = rows;
  }

  getHistory(): readonly JobHistoryRow[] {
    return this.history;
  }

  selectedRow(): JobRow | undefined {
    return this.rows[this.selected];
  }

  selectedIndex(): number {
    return this.selected;
  }

  select(index: number): void {
    if (index < 0 || index >= this.rows.length) return;
    this.selected = index;
  }

  /** Move the selection by `delta`, clamped to the current rows. */
  moveSelection(delta: number): void {
    if (this.rows.length === 0) return;
    this.selected = Math.min(this.rows.length - 1, Math.max(0, this.selected + delta));
  }

  setNotice(notice: string | undefined): void {
    this.notice = notice;
  }

  invalidate(): void {
    // No cached render state.
  }

  render(width: number): readonly string[] {
    const lines: string[] = [this.title];

    const banner = attentionBanner(this.rows.map((row) => row.job));
    if (banner !== undefined) lines.push(banner);
    lines.push("");

    lines.push("jobs");
    if (this.rows.length === 0) {
      lines.push("  (no jobs)");
    } else {
      for (const [index, row] of this.rows.entries()) {
        const marker = index === this.selected ? ">" : " ";
        lines.push(`${marker} ${formatJobRow(row.job)}`);
      }
    }

    lines.push("", "history");
    if (this.history.length === 0) {
      lines.push("  (no history)");
    } else {
      for (const row of this.history) lines.push(`  ${formatHistoryRow(row)}`);
    }

    const selected = this.selectedRow();
    if (selected !== undefined) {
      lines.push("", `job ${selected.job.jobId}`);
      for (const line of jobDetailLines(selected)) lines.push(`  ${line}`);
    }

    if (this.notice !== undefined) lines.push("", this.notice);

    return lines.map((line) => truncateToWidth(line, Math.max(1, width)));
  }

  private observeAttention(): void {
    const banner = attentionBanner(this.rows.map((row) => row.job));
    if (this.bell.update(banner)) this.ring?.();
  }
}
