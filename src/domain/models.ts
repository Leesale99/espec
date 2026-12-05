/**
 * The four domain shapes (MVP.md §3). Types only — no classes, no validation.
 * Timestamps are ISO-8601 strings so the records serialize to their stored form.
 */
import type { Phase } from "./phase.ts";

export interface Plan {
  planId: string;
  rev: number;
  goal: string;
  body: string;
  createdAt: string;
}

export interface Attempt {
  taskId: string;
  stage: "red" | "green";
  dir: string;
  note?: string;
  verifyReport?: string;
  capturedOid?: string;
  captureAt?: string;
}

/** Checkpoint document on the job task; written only by `workflow/job.ts`. */
export interface Job {
  jobId: string;
  planId: string;
  rev: number;
  baselineOid: string;
  phase: Phase;
  attempts: Attempt[];
  reason?: string;
  note?: string;
}

/** Session document family, keyed by `jobId`; written only by `operations/prove.ts`. */
export interface Proof {
  proofId: string;
  jobId: string;
  specCommitOid: string;
  candidateOid: string;
  baselineOid: string;
  checks: { argv: string[]; exitCode: number; logPath: string }[];
  verdict: "passed" | "failed";
}
