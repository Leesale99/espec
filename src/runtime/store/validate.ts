/**
 * Defensive reads for stored documents: the `Job` checkpoint, `Plan`, and
 * `Proof` are validated field by field as they come out of the store. A
 * malformed document becomes a typed `STATE_INVALID` naming the document and
 * field, never a raw TypeError in a renderer. `queries.ts` is the only caller.
 */
import type { JsonValue } from "@earendil-works/chord/json";

import { EspecError } from "../../domain/errors.ts";
import type { Job, Plan, Proof } from "../../domain/models.ts";
import { PHASES } from "../../domain/phase.ts";

/** The phase values a stored job may carry; `PHASES` is the domain's one list. */
const PHASE_VALUES: ReadonlySet<string> = new Set(PHASES);
const STATE_INVALID = "STATE_INVALID";

/**
 * Minimal defensive reads for the fields the dashboard, commands, and CLI
 * consume. This is not a schema system: a malformed stored document becomes a
 * typed `STATE_INVALID` naming the document and field instead of a raw
 * TypeError deep in a renderer.
 */
export function validateJob(value: JsonValue, doc: string): Job {
  const record = stateObject(value, doc);
  const phase = stateString(record, "phase", doc);
  if (!PHASE_VALUES.has(phase)) {
    stateInvalid(doc, "phase", `one of ${PHASES.join(", ")}`, phase);
  }

  const attempts = stateArray(record, "attempts", doc).map((entry, index) =>
    validateAttempt(entry, `${doc} attempt ${index + 1}`),
  );
  return {
    jobId: stateString(record, "jobId", doc),
    planId: stateString(record, "planId", doc),
    rev: stateNumber(record, "rev", doc),
    baselineOid: stateString(record, "baselineOid", doc),
    phase: phase as Job["phase"],
    attempts,
    ...stateOptionalString(record, "reason", doc),
    ...stateOptionalString(record, "note", doc),
  };
}

function validateAttempt(value: JsonValue, doc: string): Job["attempts"][number] {
  const record = stateObject(value, doc);
  const stage = stateString(record, "stage", doc);
  if (stage !== "red" && stage !== "green") {
    stateInvalid(doc, "stage", `"red" or "green"`, stage);
  }
  return {
    taskId: stateString(record, "taskId", doc),
    stage,
    dir: stateString(record, "dir", doc),
    ...stateOptionalString(record, "note", doc),
    ...stateOptionalString(record, "capturedOid", doc),
    ...stateOptionalString(record, "captureAt", doc),
  };
}

export function validatePlan(value: JsonValue, doc: string): Plan {
  const record = stateObject(value, doc);
  return {
    planId: stateString(record, "planId", doc),
    rev: stateNumber(record, "rev", doc),
    goal: stateString(record, "goal", doc),
    body: stateString(record, "body", doc),
    createdAt: stateString(record, "createdAt", doc),
  };
}

export function validateProof(value: JsonValue, doc: string): Proof {
  const record = stateObject(value, doc);
  const verdict = stateString(record, "verdict", doc);
  if (verdict !== "passed" && verdict !== "failed") {
    stateInvalid(doc, "verdict", `"passed" or "failed"`, verdict);
  }
  const checks = stateArray(record, "checks", doc).map((entry, index) => {
    const checkDoc = `${doc} check ${index + 1}`;
    const check = stateObject(entry, checkDoc);
    return {
      argv: stateArray(check, "argv", checkDoc).map((argument) => stateStringValue(argument, `${checkDoc} argv`)),
      exitCode: stateNumber(check, "exitCode", checkDoc),
      logPath: stateString(check, "logPath", checkDoc),
    };
  });
  return {
    proofId: stateString(record, "proofId", doc),
    jobId: stateString(record, "jobId", doc),
    specCommitOid: stateString(record, "specCommitOid", doc),
    candidateOid: stateString(record, "candidateOid", doc),
    baselineOid: stateString(record, "baselineOid", doc),
    checks,
    verdict,
  };
}

function stateObject(value: JsonValue, doc: string): Record<string, JsonValue> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    stateInvalid(doc, "document", "an object", value);
  }
  return value as Record<string, JsonValue>;
}

function stateString(record: Record<string, JsonValue>, field: string, doc: string): string {
  return stateStringValue(record[field], `${doc} ${field}`);
}

function stateStringValue(value: JsonValue | undefined, at: string): string {
  if (typeof value !== "string") stateInvalid(at, "field", "a string", value);
  return value;
}

function stateNumber(record: Record<string, JsonValue>, field: string, doc: string): number {
  const value = record[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    stateInvalid(doc, field, "a finite number", value);
  }
  return value;
}

function stateArray(record: Record<string, JsonValue>, field: string, doc: string): JsonValue[] {
  const value = record[field];
  if (!Array.isArray(value)) stateInvalid(doc, field, "an array", value);
  return value;
}

function stateOptionalString(
  record: Record<string, JsonValue>,
  field: string,
  doc: string,
): Record<string, string> {
  const value = record[field];
  if (value === undefined) return {};
  if (typeof value !== "string") stateInvalid(doc, field, "a string when present", value);
  return { [field]: value };
}

function stateInvalid(doc: string, field: string, expected: string, value: JsonValue | undefined): never {
  throw new EspecError(STATE_INVALID, `${doc}: "${field}" must be ${expected}, got ${describeStateValue(value)}`);
}

function describeStateValue(value: JsonValue | undefined): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object";
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}
