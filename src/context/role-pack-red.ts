/**
 * The `espec-red` role pack: the only capabilities the RED conversation is given.
 *
 * Why: RED's product is the failing test suite a human approves at the spec gate, so it must be able to author
 * tests; it is not allowed to implement the feature, so the pack stops at file mutation plus the `run_tests`
 * progress check — no shell, no git, no promotion. Every tool is wrapped by the audit (evidence journaling) and
 * the pack carries the `beforeTool` boundary, so a call outside this set is blocked before it runs. `run_tests`
 * takes no command: it always runs the plan's declared test command, so `replay: "safe"` cannot re-run anything the
 * model chose (D6) and the agent cannot redefine what "the tests" are. The mutating file tools keep the default
 * `unsafe` replay policy — a replayed write is journaled and retried, never authorised by a flag.
 *
 * Depends on: pi-durable's extension DSL and shipped file tools, the audit wrap beside this file, and the
 * `run_tests` tool. Consumers: the RedTask configures its conversation with it; the composition registry
 * installs it by name.
 */
import { defineExtension, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { auditBoundary, auditTool } from "./audit.ts";
import { RunTestsTool } from "./run-tests.ts";

/** What the RED agent is told it is; capabilities come from the pack, this explains the job and its stopping rule. */
export const RED_INSTRUCTIONS = [
  "You are the RED phase of an espec job.",
  "The committed plan is the `espec-plan` section and the job's receipts are the `espec-job` section. They are your",
  "whole context: there is no prior conversation to recall.",
  "Your product is the failing test suite for the plan: author tests that fail because the behaviour the plan asks",
  "for is missing, and do not implement that behaviour. Never edit source files.",
  "Use `read` to inspect the code under test, `write` and `edit` to author the tests, and `run_tests` — which always",
  "runs the plan's declared test command — to verify the tests fail for the intended reason: a missing behaviour, not",
  "a typo, an import error, or a broken test file.",
  "A capture check runs the suite afterwards and decides whether the evidence counts. Stop when the tests fail as",
  "the plan requires; finish your turn with a short report of the test files you wrote.",
].join("\n");

const Read = createReadTool();
const Write = createWriteTool();
const Edit = createEditTool();

/** The tools the RED conversation may call, by name; the boundary hook enforces exactly this set. */
export const RED_SANCTIONED_TOOLS = [Read.name, Write.name, Edit.name, RunTestsTool.name] as const;

/** The pack's tools, typed once so both the extension and the audit wraps see the same registrations. */
const tools: readonly ToolRegistration[] = [Read, Write, Edit, RunTestsTool];

export const RedRolePack: Extension = defineExtension({
  name: "espec-red",
  tools: [...tools],
  // Journal every call in the phase conversation, where the evidence belongs.
  wraps: tools.map((tool) => auditTool(tool, "red")),
  // Block anything the pack did not sanction before the tool task records intent.
  hooks: [auditBoundary("red", RED_SANCTIONED_TOOLS)],
});
