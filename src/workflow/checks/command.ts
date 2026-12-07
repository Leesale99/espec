/**
 * `espec.check.command` — the generic PROVE evidence check: run one typed command, journal whether it passed.
 *
 * Why: PROVE's authority is what its checks journaled, never what an agent claimed (decision D6). A plan declares
 * its suite as `{ name, command, mode }`, so build, tests, lint, or a diff guard are all the same evidence shape:
 * one command in the phase workspace and one typed outcome a gate can read. The command is typed input, never a
 * literal here, and it runs through the phase conversation's environment, so the worktree executes it.
 *
 * The intent → effect → outcome sandwich and the environment resolution are the shared skeleton's; this file
 * contributes only the judgement: exit code zero is a pass, and everything else is a failure whose status the
 * supervisor composes into the verdict.
 *
 * Depends on: pi-durable's task DSL and the skeleton beside it. Consumers: the ProveTask, which spawns one check
 * per plan-declared command and joins each journaled outcome.
 */
import { defineTask } from "@earendil-works/pi-durable";
import { commandCheck, type EvidenceCheckpoint } from "./skeleton.ts";

export type CommandCheckInput = {
  planId: string;
  /** The prove attempt whose evidence this check contributes to. */
  attempt: number;
  /** The check's plan-declared name, e.g. `tests` — the label the ProofDoc records. */
  name: string;
  /** The command, supplied by the workflow from the plan's typed suite. */
  command: string;
};

/** What the check settled with: one check's evidence, journaled before the verdict reads it. */
export type CommandCheckResult = {
  planId: string;
  attempt: number;
  name: string;
  command: string;
  /** Exit code zero: the check's own verdict, which the PROVE composition reads. */
  passed: boolean;
  exitCode: number;
  /** Journaled reference to the captured output (the environment's spill file), when there was one. */
  outputRef?: string;
};

export const CommandCheckTask = defineTask<CommandCheckInput, EvidenceCheckpoint, CommandCheckResult>({
  name: "espec.check.command",
  version: 1,
  initial: () => ({ phase: "intent" }),
  phases: commandCheck<CommandCheckInput, CommandCheckResult>({
    probe: (input) => ({
      judge: (run) => ({
        ok: true,
        result: {
          planId: input.planId,
          attempt: input.attempt,
          name: input.name,
          command: input.command,
          passed: run.exitCode === 0,
          exitCode: run.exitCode,
          ...(run.outputRef === undefined ? {} : { outputRef: run.outputRef }),
        },
      }),
    }),
    missingEnvironment: "The phase conversation has no environment, so the check command cannot run.",
    detail: (input) => ({ planId: input.planId, attempt: input.attempt, name: input.name, command: input.command }),
  }),
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
  /** Version 1 is the first definition; a bump replaces these casts with a real conversion. */
  migrate: (input, checkpoint) => ({
    input: input as CommandCheckInput,
    checkpoint: checkpoint as EvidenceCheckpoint,
  }),
});
