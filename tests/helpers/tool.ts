/**
 * A recording tool-call step for the scripted faux model.
 *
 * Why: every phase suite scripts "the model calls this tool with these arguments, then answers", and hand-writing the
 * `fauxAssistantMessage([fauxToolCall(...)], { stopReason: "toolUse" })` incantation in each test obscures the assertion.
 * One helper makes the call step explicit and gives every call a readable default id, so an audit entry or a tool result
 * can be found by name. Depends on pi-ai's faux provider. Used by: `tests/red-slice.test.ts` and later phase suites.
 */
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";

/** A model step that calls one tool; `id` defaults to the tool name so a suite can match the call. */
export function toolStep(name: string, args: Record<string, unknown>, id = name): FauxResponseStep {
	return fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
}
