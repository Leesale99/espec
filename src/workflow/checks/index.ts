/** The checks module's public surface: the shared check sandwich and the two evidence check tasks. */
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
