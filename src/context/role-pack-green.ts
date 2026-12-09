/**
 * The GREEN role pack — audited `read`, `write`, `edit` and `run_tests`, and nothing else.
 *
 * What: one extension that declares the four tools GREEN may execute, wraps each with `auditTool("green", ...)`, and
 * installs the pack boundary hook.
 * Why: GREEN implements the approved plan in `/src`, so it needs the same coding surface RED has for `/spec`; every
 * mutating tool it calls is audited, so there is no unaudited writer in its conversation. `bash` is deliberately
 * absent: GREEN's only progress check is the plan's declared command through `run_tests`, never a model-chosen shell.
 * GREEN's workspace boundary is enforced by the backend's scoped environment, not by trusting the model.
 * Depends on: pi-durable's coding tool factories (`/tools`) and tool DSL, the audit seam, and `run-tests.ts`. Consumers:
 * the GREEN task factory (it configures every attempt with this pack), the test registry, and the guard suite.
 */
import { defineExtension, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { auditWraps, boundaryHook } from "./audit.ts";
import { RunTests } from "./run-tests.ts";

/** The tools GREEN may call, in the order the model sees them. */
const GREEN_TOOLS: ToolRegistration[] = [createReadTool(), createWriteTool(), createEditTool(), RunTests];

/** GREEN's tool surface: implement the plan in `/src`, read what it wrote, and run the plan's capture command. */
export const GreenRolePack: Extension = defineExtension({
	name: "espec-green",
	tools: GREEN_TOOLS,
	wraps: auditWraps("green", GREEN_TOOLS),
	hooks: [boundaryHook("green", GREEN_TOOLS.map((tool) => tool.name))],
});
