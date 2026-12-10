/** The Agent shape zone's public surface: the plan context extension, the role packs, the audit seam, and `run_tests`. */
export {
	ESPEC_CONTEXT_PREFIX,
	activePlan,
	createEspecContext,
	especContextName,
	planIdOfAgent,
	type Context,
} from "./sections.ts";
export { RedRolePack } from "./role-pack-red.ts";
export { GreenRolePack } from "./role-pack-green.ts";
export { RunTests } from "./run-tests.ts";
export { auditTool, auditWraps, boundaryHook } from "./audit.ts";
