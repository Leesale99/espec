/**
 * The Projection zone's public surface, and the only way into `src/ui/`.
 *
 * What: the plain boundary values a dashboard renders and the read-only source it reads them from
 * (`boundary.ts`), the pure deterministic renderer (`dashboard.ts`), and the two host calls
 * `currentDashboard`/`followDashboard` (`main.ts`).
 * Why: a projection is never a writer and never a gate, so a UI can be added or dropped without the engine noticing.
 * This barrel exports values and types only — no engine object, no watch handle, and no controller method — which is what
 * lets `composition/dashboard-source.ts` supply the source while `ui/` stays ignorant of the Harness behind it
 * (AGENTS.md rule 7). Consumers: the host entry point, the composition zone's source factory (which produces the
 * boundary values), and the guard suite.
 */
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
