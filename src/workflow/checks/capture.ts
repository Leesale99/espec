/**
 * `espec.check.capture` — the RED evidence check: does the attempt's suite fail appropriately?
 *
 * Why: "tests must fail appropriately" is what a human approves at the spec gate, so it is evidence
 * and therefore a child task, not a capability call (decision D6). Its terminal outcome is the
 * receipt the supervisor joins, durable the moment the check finishes: a host crash between "the
 * tests ran" and "the result was reported" can never make a human approve recomputed evidence.
 *
 * The command is typed input, never a literal here, and it runs through the phase conversation the task is
 * attached to, so the sandbox — not the host — executes it. The intent → effect → outcome sandwich and the
 * environment resolution are the shared skeleton's; this file contributes only the judgement: a nonzero exit
 * together with failing test lines is the capture RED was asked for.
 *
 * Depends on: pi-durable's task DSL and the skeleton beside it. Consumers: the RedTask, which spawns one check
 * per attempt and joins its journaled outcome.
 */
import { defineTask } from "@earendil-works/pi-durable";
import { commandCheck, type CommandJudgement, type CommandProbe, type EvidenceCheckpoint } from "./skeleton.ts";

/** The default line pattern: TAP, which this project's own suite prints for a failing test. */
export const DEFAULT_FAILURE_PATTERN = "^not ok";

export type CaptureInput = {
  planId: string;
  /** The RED attempt whose tests are being judged. */
  attempt: number;
  /** The test command, supplied by the workflow from typed input. */
  command: string;
  /** Line pattern counting failing tests; defaults to TAP's `not ok`. */
  failurePattern?: string;
};

/** What the check settled with: the RED attempt's evidence, journaled before any gate reads it. */
export type CaptureResult = {
  planId: string;
  attempt: number;
  /** The command failed and at least one test failed: RED captured the behaviour the plan asks for. */
  matchedSpec: boolean;
  /** Failing test lines the run reported. */
  failures: number;
  /** Journaled reference to the captured output (the environment's spill file), when there was one. */
  outputRef?: string;
};

/** Counts lines matching a pattern across streamed chunks, without retaining the output. */
function failureCounter(patternSource: string): { push(text: string): void; total(): number } {
  const pattern = new RegExp(patternSource);
  let pending = "";
  let failures = 0;
  return {
    push(text: string): void {
      pending += text;
      const complete = pending.split("\n");
      pending = complete.pop() ?? "";
      for (const line of complete) if (pattern.test(line)) failures += 1;
    },
    total(): number {
      if (pending !== "" && pattern.test(pending)) failures += 1;
      pending = "";
      return failures;
    },
  };
}

/** RED's judgement: the suite must fail, and at least one test must say so. */
function captureProbe(input: CaptureInput): CommandProbe<CaptureResult> {
  const counter = failureCounter(input.failurePattern ?? DEFAULT_FAILURE_PATTERN);
  return {
    onOutput: (text) => counter.push(text),
    judge: (run): CommandJudgement<CaptureResult> => {
      const failures = counter.total();
      return {
        ok: true,
        result: {
          planId: input.planId,
          attempt: input.attempt,
          matchedSpec: run.exitCode !== 0 && failures > 0,
          failures,
          ...(run.outputRef === undefined ? {} : { outputRef: run.outputRef }),
        },
      };
    },
  };
}

export const CaptureTask = defineTask<CaptureInput, EvidenceCheckpoint, CaptureResult>({
  name: "espec.check.capture",
  version: 1,
  initial: () => ({ phase: "intent" }),
  phases: commandCheck<CaptureInput, CaptureResult>({
    probe: captureProbe,
    missingEnvironment:
      "The phase conversation has no environment, so the capture command cannot run.",
    detail: (input) => ({ planId: input.planId, attempt: input.attempt, command: input.command }),
  }),
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
  /** Version 1 is the first definition; a bump replaces these casts with a real conversion. */
  migrate: (input, checkpoint) => ({
    input: input as CaptureInput,
    checkpoint: checkpoint as EvidenceCheckpoint,
  }),
});
