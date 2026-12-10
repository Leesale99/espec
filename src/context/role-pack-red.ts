/** The RED role pack — audited `read`, `write`, `edit` and `run_tests`, and nothing else; `bash` is deliberately absent. */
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
