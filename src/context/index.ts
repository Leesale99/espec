/**
 * The Agent-shape zone's public surface: extensions, sections, role packs, and the tools and wraps they carry.
 *
 * Why: capabilities are values that a phase task selects and the registry installs, so they need one named
 * export per intent — and nothing else in `src/` may define a tool, a section, a wrap, or a hook (AGENTS.md
 * ownership rule 4). The audit wrap is the phase packs' evidence layer: it journals every tool call in the
 * phase conversation and enforces the pack's sanctioned tool set with a `beforeTool` hook.
 *
 * Depends on: pi-durable's DSL and the state barrel. Consumers: the phase tasks (configure a conversation)
 * and the composition root (install in the registry).
 */
export {
  activePlan,
  contextExtensionName,
  createEspecContext,
  planIdOfAgent,
  type ActivePlan,
} from "./sections.ts";
export { RED_INSTRUCTIONS, RED_SANCTIONED_TOOLS, RedRolePack } from "./role-pack-red.ts";
export { GREEN_INSTRUCTIONS, GREEN_SANCTIONED_TOOLS, GreenRolePack } from "./role-pack-green.ts";
export { auditBoundary, auditTool } from "./audit.ts";
export { RunTestsTool, type RunTestsDetails } from "./run-tests.ts";
