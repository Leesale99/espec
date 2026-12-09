/**
 * The RED role pack — audited `read`, `write`, `edit` and `run_tests`, and nothing else.
 *
 * What: one extension that declares the four tools RED may execute, wraps each with `auditTool("red", ...)`, and installs
 * the pack boundary hook.
 * Why: RED writes the failing suite the spec gate approves, so a read-only RED would invert who authors the spec
 * (design §7); and because every mutating tool RED has is audited, there is no unaudited writer in its conversation.
 * `bash` is deliberately absent: a shell would be a command channel the plan never declared. RED's workspace boundary
 * is enforced by the backend's scoped environment, not by trusting the model.
 * Depends on: pi-durable's coding tool factories (`/tools`) and tool DSL, the audit seam, and `run-tests.ts`. Consumers:
 * the RED task factory (it configures every attempt with this pack), the test registry, and the guard suite.
 */
import { defineExtension, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { auditWraps, boundaryHook } from "./audit.ts";
import { RunTests } from "./run-tests.ts";

/** The tools RED may call, in the order the model sees them. */
const RED_TOOLS: ToolRegistration[] = [createReadTool(), createWriteTool(), createEditTool(), RunTests];

/** RED's tool surface: write the suite in `/spec`, read what it wrote, and run the plan's capture command. */
export const RedRolePack: Extension = defineExtension({
	name: "espec-red",
	tools: RED_TOOLS,
	wraps: auditWraps("red", RED_TOOLS),
	hooks: [boundaryHook("red", RED_TOOLS.map((tool) => tool.name))],
});
