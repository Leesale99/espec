/**
 * The skeleton every evidence check shares: commit the intent, run the command between commits, judge what it did.
 *
 * Why: an evidence check's authority is its journaled outcome, so the command must never run inside a commit and its
 * result must be committed the moment it exists (decision D6). Writing that sandwich once keeps the ordering
 * (intent → effect → outcome) identical in every check: a crash leaves a durable "this check began", never a check
 * that silently vanished. What a crash cannot avoid is re-execution: the intent phase is the only checkpoint before
 * the command, so a crash after the command ran but before its outcome commits re-runs the command on resume. There
 * is deliberately no "effect began" memo, and none would help — a memo written before the command still requires the
 * command to run again when the crash precedes it. The contract instead is idempotence: check commands are
 * verification-only, so re-running them is harmless. That is the design reason only `checks/` may run commands
 * (AGENTS.md rule 3) and why a non-idempotent check command is a contract violation, not an operational risk. What
 * differs per check is only how a finished command is judged, which is the probe a caller passes in.
 *
 * Depends on: pi-durable's task DSL only. Consumers: the capture check (RED's evidence) and the command check
 * (PROVE's generic `{name, command}` evidence) beside it.
 */
import type { JsonObject, PhaseHandler } from "@earendil-works/pi-durable";

/** The checkpoint every evidence check shares: the intent, then the run its outcome is committed after. */
export type EvidenceCheckpoint = { phase: "intent" } | { phase: "run" };

/** The spill policy of a check's command: keep the complete output in a file once it stops being small. */
const SPILL = { afterBytes: 65_536, afterLines: 512 } as const;

/** What a finished command reported, before any check-specific interpretation. */
export type CommandRun = {
  /** The process exit status: the evidence's first fact. */
  exitCode: number;
  /** Journaled reference to the captured output (the environment's spill file), when there was one. */
  outputRef?: string;
};

/** How a check judges the command it ran: its typed outcome, or why the run could not be judged at all. */
export type CommandJudgement<R> =
  | { ok: true; result: R }
  | { ok: false; message: string };

/** One run's observation: the output stream while it runs, and the judgement once it finished. */
export type CommandProbe<R> = {
  /** Observe each decoded chunk as it arrives; the probe never retains the output itself. */
  onOutput?(text: string): void;
  /** Judge the finished command; called outside the outcome commit, whose result it produces. */
  judge(run: CommandRun): CommandJudgement<R>;
};

/** What a check tells a caller about itself: the typed input and the structured failure detail. */
export type CommandSpec<I extends { command: string }, R> = {
  /** Prepare the run's observation, once per execution. */
  probe(input: I): CommandProbe<R>;
  /** The message for a phase conversation that resolves no environment at all. */
  missingEnvironment: string;
  /** The structured detail a failed outcome carries. */
  detail(input: I): JsonObject;
};

/**
 * Build the two phases an evidence check owns. The `intent` phase commits that the check began and names the run
 * phase, so an interrupted check resumes there and re-runs its (verification-only, idempotent) command; the `run`
 * phase resolves the phase conversation's environment, executes the command, and commits the judgement in one
 * terminal commit.
 */
export function commandCheck<I extends { command: string }, R>(
  spec: CommandSpec<I, R>,
): {
  intent: PhaseHandler<I, { phase: "intent" }, EvidenceCheckpoint, R, object>;
  run: PhaseHandler<I, { phase: "run" }, EvidenceCheckpoint, R, object>;
} {
  return {
    intent: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: "running", checkpoint: { phase: "run" } }), context);
    },

    run: async (task, runtime, context) => {
      const input = task.input;
      const env = await runtime.env(context);
      if (env === undefined) {
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "failed",
              error: { message: spec.missingEnvironment, detail: spec.detail(input) },
            },
          }),
          context,
        );
        return;
      }

      const probe = spec.probe(input);
      const onOutput = probe.onOutput;
      const executed = await env.exec(
        input.command,
        { spill: SPILL, ...(onOutput === undefined ? {} : { onOutput: (text: string) => onOutput(text) }) },
        context,
      );
      const judgement: CommandJudgement<R> = !executed.ok
        ? { ok: false, message: `The check command could not run: ${executed.error.message}` }
        : probe.judge({
            exitCode: executed.value.exitCode,
            ...(executed.value.spillPath === undefined ? {} : { outputRef: executed.value.spillPath }),
          });

      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: judgement.ok
            ? { status: "completed", result: judgement.result }
            : { status: "failed", error: { message: judgement.message, detail: spec.detail(input) } },
        }),
        context,
      );
    },
  };
}
