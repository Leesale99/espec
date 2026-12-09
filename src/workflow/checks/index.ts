/**
 * The checks module's public surface: the sandwich every evidence check is built from.
 *
 * What: `commandCheck`, `checkKey`, the input/state/result/probe/verdict types, and the two evidence check tasks —
 * `espec.check.capture` (RED's failing suite) and `espec.check.command` (PROVE's plan-declared verification command).
 * Why: a module made of several files meets the rest of the tree through one barrel, so the check family's shape
 * (`{ passed, exit, outputRef? }` journaled before any gate reads it) is stated once here. This directory is the
 * workflow's external-verification site (rule 3/5): `capture.ts` runs RED's plan-declared command and `command.ts`
 * runs PROVE's, both in the phase conversation's workspace and both settling failure as a completed task.
 * Consumers: the prove/red phase tasks (`espec.check.*` definitions) and the guard suite.
 */
export {
	checkKey,
	commandCheck,
	type CheckContext,
	type CheckInput,
	type CheckProbe,
	type CheckProbeResult,
	type CheckResult,
	type CheckRuntime,
	type CheckState,
	type CheckVerdict,
	type CommandCheckInput,
} from "./skeleton.ts";
export { CaptureTask, type CaptureInput } from "./capture.ts";
export { CommandCheckTask, type CommandCheckTaskInput } from "./command.ts";
