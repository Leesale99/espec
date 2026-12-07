/**
 * The Admission & machine zone's public surface, and the only way into `src/composition/`.
 *
 * Why: this is the top of the import graph — storage, the session lock, `Harness.open`, the registry, the
 * controller verbs, and the environment callback all live here — so its barrel is the whole machine a host
 * may touch. Plain values and controller methods cross it; no Harness object is re-exported for a UI to
 * drive, and no client needs anything but a verb (AGENTS.md ownership rules 1 and 7).
 *
 * Depends on: the composition files beside it. Consumers: tests and the future CLI/TUI entrypoint.
 */
export { openSession, SessionLockedError, SESSION_DB_FILE, type SessionHandle } from "./session.ts";
export {
  createController,
  PlanAlreadyCommittedError,
  PlanValidationError,
  UnknownPlanError,
  WrongGateError,
  type Controller,
  type ControllerOptions,
  type GatePhaseExpectation,
} from "./controller.ts";
export {
  createSandboxEnvironment,
  type EnvironmentResolver,
  type SandboxEnvironmentFactory,
} from "./environment.ts";
export { openEspec, type EspecMachine, type EspecOpenOptions } from "./main.ts";
export { createDashboardSource } from "./dashboard-source.ts";
