/** The GREEN role pack — audited `read`, `write`, `edit` and `run_tests`, and nothing else; `bash` is deliberately absent. */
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
