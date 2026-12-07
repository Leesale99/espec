/**
 * The Projection zone's public surface, and the only way into `src/ui/`.
 *
 * Why: a dashboard is watches and rendering, nothing else. This barrel exports the plain boundary the composition
 * adapter fills (`DashboardSource`, `DashboardSnapshot`, the summary types), the deterministic renderer, and the two
 * host calls (`currentDashboard`, `followDashboard`). No Harness, storage, or verb crosses here, so any client built
 * on this zone can only read.
 *
 * Depends on: `boundary.ts`, `dashboard.ts`, and `main.ts` beside it. Consumers: `src/composition/dashboard-source.ts`
 * and the future CLI/TUI entrypoint.
 */
export type {
  ApprovedPlanSummary,
  DashboardSnapshot,
  DashboardSource,
  DashboardVerb,
  GateSummary,
  JobSummary,
  JobTaskFact,
  PromoteSummary,
  ProofSummary,
} from "./boundary.ts";
export { renderDashboard } from "./dashboard.ts";
export { currentDashboard, followDashboard } from "./main.ts";
