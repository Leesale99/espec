/**
 * The checks module's public surface: the sandwich every evidence check is built from.
 *
 * What: `commandCheck`, `checkKey`, and the input/state/result/probe types — the skeleton the capture and command
 * checks of Phases 3–6 are written on.
 * Why: a module made of several files meets the rest of the tree through one barrel, so the check family's shape
 * (`{ passed, exit, outputRef? }` journaled before any gate reads it) is stated once here. This directory is also the
 * only place `src/` may execute an external verification command (rule 5) — empty of executors in this phase.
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
	type CommandCheckInput,
} from "./skeleton.ts";
