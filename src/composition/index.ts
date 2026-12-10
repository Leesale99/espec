/**
 * The Admission and machine zone's public surface, and the only way into `src/composition/`.
 *
 * What: the root a host drives — `openEspec` and its `Machine`, the live-settings holder, the typed refusals, the host
 * job backend, the reconciliation observer, and the dashboard source that turns watches into the ui boundary. Why:
 * admission is the single place where signals are delivered and plans are admitted, so a client needs nothing but a
 * verb; this barrel is that surface until a named client contract exists (design doc §9). May import pi-durable
 * (storage and its `env` types included), pi-schema, `node:*` builtins, `proper-lockfile`, and our state, workflow,
 * context, and ui boundary types; nothing outside this zone touches storage, takes the session lock, or opens a Harness.
 * Consumers: the host entry point, the ui projections, and the guard suite.
 *
 * The nine verbs are the client-facing contract (`Controller`); `openEspec` also returns the live `settings` holder, the
 * open `Harness` (the host handle a projection attaches watches to), and `close()`.
 */
export { InvalidPlanId, createHostBackend, type HostBackendOptions } from "./backend-git.ts";
export { createDashboardSource, type DashboardMachine, type DashboardSourceOptions } from "./dashboard-source.ts";
export {
	PlanAlreadyCommittedError,
	PlanValidationError,
	SessionLockedError,
	UnknownPlanError,
	WrongGateError,
} from "./errors.ts";
export { openEspec, type EspecContext, type Machine, type OpenEspecOptions } from "./main.ts";
export { reconcile, type ReconcileContext, type ReconcileOptions } from "./reconcile.ts";
export { createLiveSettings, type LiveSettings } from "./settings.ts";
export type { AbortOutcome, ApproveInput, Controller } from "./controller.ts";
