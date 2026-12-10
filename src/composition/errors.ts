/**
 * The typed refusals the machine answers with: one error class per failed precondition, each raised before its commit
 * so a refusal is observably zero writes.
 */
import type { ValidationError } from "@earendil-works/pi-schema";
import type { JobPhase } from "../state/index.ts";

/** The session directory is already driven by another process (proper-lockfile reported `ELOCKED`). */
export class SessionLockedError extends Error {
	/** The directory that is already locked. */
	readonly dir: string;

	constructor(dir: string) {
		super(`the session at ${dir} is already open in another process`);
		this.name = "SessionLockedError";
		this.dir = dir;
	}
}

/**
 * A plan seed the admission validator refused, or a backend the MVP does not implement; `path` is the first failing
 * JSON Pointer, so a caller can say which field to fix.
 */
export class PlanValidationError extends Error {
	readonly planId: string;
	readonly errors: readonly ValidationError[];
	/** The first failing JSON Pointer: the field that made the plan invalid. */
	readonly path: string;

	constructor(planId: string, errors: readonly ValidationError[], reason?: string) {
		const first = errors[0];
		const detail =
			reason ?? (first === undefined ? "the seed is not a plan" : `${first.path || "(plan)"}: ${first.message}`);
		super(`plan ${planId} was not admitted: ${detail}`);
		this.name = "PlanValidationError";
		this.planId = planId;
		this.errors = errors;
		this.path = first?.path ?? "";
	}
}

/** The planId already names a committed plan; one planId is one job lifecycle, so it cannot be admitted twice. */
export class PlanAlreadyCommittedError extends Error {
	readonly planId: string;

	constructor(planId: string) {
		super(`plan ${planId} is already committed; amend it instead of admitting it again`);
		this.name = "PlanAlreadyCommittedError";
		this.planId = planId;
	}
}

/** No committed `PlanDoc` exists for this planId: amend, answer, or abort it only after `commitPlan`. */
export class UnknownPlanError extends Error {
	readonly planId: string;

	constructor(planId: string) {
		super(`plan ${planId} was never committed`);
		this.name = "UnknownPlanError";
		this.planId = planId;
	}
}

/** The job is not parked in the phase this verb addresses, so the signal would be latched for a gate nobody saw. */
export class WrongGateError extends Error {
	readonly planId: string;
	/** The phase the verb addresses. */
	readonly expected: JobPhase;
	/**
	 * The phase the job is actually in, or `pending` between admission and the plan-gate sleep — the crash-recovery
	 * edge, not the normal path.
	 */
	readonly actual: string;

	constructor(planId: string, expected: JobPhase, actual: string) {
		super(`plan ${planId} is in phase ${actual}, not ${expected}; the decision was not delivered`);
		this.name = "WrongGateError";
		this.planId = planId;
		this.expected = expected;
		this.actual = actual;
	}
}
