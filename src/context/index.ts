/**
 * The Agent shape zone's public surface, and the only way into `src/context/`.
 *
 * What: what an agent is made of — extensions, prompt sections, role packs, audit wraps, and the sanctioned
 * `run_tests` tool — all rendered from committed documents rather than inherited conversation history. Why:
 * a phase task's conversation is assembled here, so the loop's instructions and tools have exactly one
 * owner; this barrel is how workflow and composition install them. May import state and the pi-durable DSL;
 * this is the only zone that defines tools, sections, or hooks, and a `replay: "safe"` tool lives here only
 * when re-running it is harmless. Consumers: workflow, composition, and the guard suite.
 * This is the phase shape's only entry point: a plan's context extension, the RED and GREEN role packs, the sanctioned
 * progress tool, and the pure readers/derivations the workflow and tests share.
 */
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
