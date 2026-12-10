/**
 * The Admission and machine zone's public surface: `openEspec` and its `Machine`, the live settings holder, the typed
 * refusals, the host job backend, reconciliation, and the dashboard source.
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
