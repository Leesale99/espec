/**
 * The check sandwich — intent commit, effect, outcome commit — as the one shape every evidence check shares.
 *
 * What: `commandCheck({ key, input, probe, verdict? })` journals the intended effect key first-write-wins, runs the
 * injected probe only after that commit returned, and commits the typed outcome `{ passed, exit, outputRef? }` (plus
 * the output line count the streamed-output counter keeps); `checkKey(planId, checkName, attempt)` derives the effect
 * key as a pure function of those three values. `verdict` lets a check whose success is not `exit === 0` — RED's
 * capture expects the suite to fail — judge the same report without a second executor.
 * Why: a check is the only place the workflow learns an external fact, so a crash between "we ran it" and "it passed"
 * must be recoverable without a second run (design record D6, the effect sandwich): the intent is durable before the
 * effect starts, and an outcome already journaled short-circuits the effect on a rerun. This phase injects the probe so
 * no command is executed here at all — the external executors land in `checks/command.ts` and `checks/capture.ts` in
 * Phases 3–6, on this skeleton.
 * Depends on: pi-durable's task runtime only (the key is pure; the outcome is a memo and a terminal result).
 * Consumers: the evidence check tasks of Phases 3–6.
 */
import type { JsonObject, PhaseHandler } from "@earendil-works/pi-durable";

/** What a skeleton check task is given: the plan, the check name, and the attempt whose evidence it is. */
export type CheckInput = { planId: string; check: string; attempt: number };

/** The skeleton's durable checkpoint: one immediately-terminal attempt. */
export type CheckState = { phase: "check" };

/** What a completed check hands whoever reads it: the verdict, its exit code, and where its output went. */
export type CheckResult = {
	phase: "check";
	/** The effect key the check ran under. */
	key: string;
	passed: boolean;
	exit: number;
	/** How many output lines the effect produced — the streamed-output counter. */
	lines: number;
	/** The name the streamed output is journaled under; absent when the effect produced no output. */
	outputRef?: string;
};

/** What the effect reports back: its exit code and, optionally, the lines it streamed. */
export type CheckProbeResult = { exit: number; output?: readonly string[] };

/** How a check judges a report; the default is the ordinary `exit === 0`. */
export type CheckVerdict = (report: CheckProbeResult) => boolean;

/** The effect itself, injected: this phase runs no external command, so the caller supplies what "runs" it. */
export type CheckProbe = (input: JsonObject) => CheckProbeResult | Promise<CheckProbeResult>;

/** The three types a check phase handler receives, derived from `PhaseHandler` so the zone needs no chord import. */
export type CheckRuntime = Parameters<PhaseHandler<CheckInput, CheckState, CheckState, CheckResult, object>>[1];
export type CheckContext = Parameters<PhaseHandler<CheckInput, CheckState, CheckState, CheckResult, object>>[2];

/** The memo holding the intended effect key; first-write-wins, so a rerun keeps the key it started under. */
const INTENT = "check.intent";
/** The memo holding the journaled outcome; present means the effect already ran and must not run again. */
const OUTCOME = "check.outcome";

/** What the intent memo stores: the effect key and when the intent committed. */
type CheckIntent = { key: string; at: number };

/**
 * The effect key of one check attempt: the same plan, check and attempt always derive the same key, and a different
 * attempt derives a different one, so a retry's evidence can never overwrite the attempt that justified it.
 */
export function checkKey(planId: string, checkName: string, attempt: number): string {
	return `check:${planId}:${checkName}:${attempt}`;
}

/** What `commandCheck` needs: the task's runtime and context, the derived key, the probe's input, the probe, and
 * optionally how to judge a report whose success is not an exit of zero. */
export type CommandCheckInput = {
	runtime: CheckRuntime;
	context: CheckContext;
	/** `checkKey(...)`: the effect key this attempt is journaled under. */
	key: string;
	/** What the probe runs against. */
	input: JsonObject;
	/** The effect. Runs only after the intent commit returned. */
	probe: CheckProbe;
	/** Default: `report.exit === 0`. */
	verdict?: CheckVerdict;
};

/**
 * Run one check as intent → effect → outcome, and settle the task with the outcome.
 *
 * The ordering is the whole point: the memoized intent is durable before `probe` is called, and a rerun that finds a
 * journaled outcome reports it instead of running the effect again. Every write happens inside a commit or a memo; the
 * effect happens between them, never inside one.
 */
export async function commandCheck(args: CommandCheckInput): Promise<void> {
	const journaled = await args.runtime.memo<CheckResult>(OUTCOME, args.context);
	if (journaled !== undefined) {
		await settle(args, journaled);
		return;
	}
	const intent = await args.runtime.memo<CheckIntent>(
		INTENT,
		{ key: args.key, at: args.runtime.now() },
		args.context,
	);
	const report = await args.probe(args.input);
	const lines = report.output?.length ?? 0;
	const result: CheckResult = {
		phase: "check",
		key: intent.key,
		passed: (args.verdict ?? ((candidate) => candidate.exit === 0))(report),
		exit: report.exit,
		lines,
		...(lines === 0 ? {} : { outputRef: `${intent.key}/output` }),
	};
	await args.runtime.memo(OUTCOME, result, args.context);
	await settle(args, result);
}

/** Commit the terminal outcome: the check's only durable end. */
async function settle(args: CommandCheckInput, result: CheckResult): Promise<void> {
	await args.runtime.commit(
		() => ({ status: "terminal", outcome: { status: "completed", result } }),
		args.context,
	);
}
