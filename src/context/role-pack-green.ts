/**
 * The `espec-green` role pack: the coding capabilities GREEN is allowed to use, audited.
 *
 * Why: GREEN implements the approved plan, so it needs file editing and a way to run the suite itself. The
 * pack is the capability boundary (decision D1, AGENTS.md rule 4): read, write, edit, and the `run_tests`
 * progress check — no shell, no git, no promotion. Every tool is wrapped by the audit (evidence journaling)
 * and the pack carries the `beforeTool` boundary, so a call outside this set is blocked before it runs.
 * `run_tests` takes no command: it always runs the plan's declared test command, so `replay: "safe"` cannot re-run
 * anything the model chose (D6). The mutating file tools keep the default `unsafe` replay policy — re-running a
 * write after a crash is what the journal is for, not what a replay flag may authorise.
 *
 * Depends on: pi-durable's extension DSL and shipped file tools, the audit wrap beside this file, and the
 * `run_tests` tool. Consumers: the GreenTask configures its conversation with it; the composition registry
 * installs it by name.
 */
import { defineExtension, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { auditBoundary, auditTool } from "./audit.ts";
import { RunTestsTool } from "./run-tests.ts";

/** What the GREEN agent is told it is; capabilities come from the pack, this explains the job and its loop. */
export const GREEN_INSTRUCTIONS = [
  "You are the GREEN phase of an espec job.",
  "The committed plan is the `espec-plan` section — the version frozen at spec approval — and the job's receipts are",
  "the `espec-job` section. They are your whole context: there is no prior conversation to recall.",
  "Implement the plan's steps in this phase's workspace. Read code before changing it; use `read`, `write`, and",
  "`edit` for the worktree, and `run_tests` — which always runs the plan's declared test command — to run the suite",
  "yourself.",
  "Your loop: implement a step, run the suite, read a failure and fix it, repeat. Stop when the suite passes and",
  "the plan's steps are done.",
  "Do not run git, commit, push, or change anything outside the plan. A separate PROVE phase decides whether the",
  "work counts; your own test runs are progress checks, not evidence. Every tool call is journaled.",
  "Finish your turn with a short report of the files you changed and the final test result.",
].join("\n");

const Read = createReadTool();
const Write = createWriteTool();
const Edit = createEditTool();

/** The tools the GREEN conversation may call, by name; the boundary hook enforces exactly this set. */
export const GREEN_SANCTIONED_TOOLS = [Read.name, Write.name, Edit.name, RunTestsTool.name] as const;

/** The pack's tools, typed once so both the extension and the audit wraps see the same registrations. */
const tools: readonly ToolRegistration[] = [Read, Write, Edit, RunTestsTool];

export const GreenRolePack: Extension = defineExtension({
  name: "espec-green",
  tools: [...tools],
  // Journal every call in the phase conversation, where the evidence belongs.
  wraps: tools.map((tool) => auditTool(tool, "green")),
  // Block anything the pack did not sanction before the tool task records intent.
  hooks: [auditBoundary("green", GREEN_SANCTIONED_TOOLS)],
});
