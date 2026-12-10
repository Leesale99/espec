/** The Projection zone's public surface: the boundary values, the pure renderer, and the two host calls. */
export {
	type DashboardSnapshot,
	type DashboardSource,
	type DashboardVerb,
	type DivergenceSummary,
	type GateReceiptSummary,
	type GatesSummary,
	type JobSnapshot,
	type JobTaskFact,
	type ParkSummary,
	type PlanSummary,
	type ProofSummary,
	type RunSummary,
	type SpecGateSummary,
} from "./boundary.ts";
export { renderDashboard } from "./dashboard.ts";
export { currentDashboard, followDashboard } from "./main.ts";
