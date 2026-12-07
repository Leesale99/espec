/**
 * `run_tests` — the phase's progress-check runner: the plan's declared test command, and nothing the model chooses.
 *
 * Why: RED and GREEN iterate ("do the tests fail for the right reason?", "is the suite green yet?") without waiting
 * for the evidence cycle, so they need a cheap way to run the suite. It is a capability call, never evidence
 * (decision D6), so no gate reads it — but the command must still be the plan's, because a progress check that runs
 * an arbitrary model-chosen command would (a) make a `replay: "safe"` tool a way to run anything in the worktree and
 * (b) let the agent redefine what "the tests" are. The tool therefore takes no command argument: it resolves the plan
 * its conversation renders — `JobDoc.approvedPlan` once the spec gate froze it, else `PlanDoc` — through
 * `activePlan()`, and runs that plan's `capture.command`. The planId comes from the conversation's own context
 * extension (`planIdOfAgent()`), never from the model. A plan that declares no capture command gets a typed failure
 * (fail closed), so no default is invented on the human's behalf. Re-running the declared command twice is harmless,
 * which is what keeps `replay: "safe"` honest. The workspace comes from the environment the composition root builds
 * for the phase conversation (from `SandboxDoc`), so the host filesystem is never touched directly.
 *
 * Depends on: pi-durable's tool DSL (pi-schema parameters, the execution API's `DocumentReader`) and its
 * `ExecutionEnv`; the context sections beside this file for the plan resolution. Consumers: the RED and GREEN role
 * packs. Nothing outside `src/context/` may define a tool.
 */
import { defineTool } from "@earendil-works/pi-durable";
import { num, obj, opt } from "@earendil-works/pi-schema";
import { activePlan, planIdOfAgent } from "./sections.ts";

/** Lines of output the model is handed; the complete output stays in the environment's spill file. */
const OUTPUT_TAIL_LINES = 40;

export type RunTestsDetails = {
  /** The command that ran, or null when there was none to run (fail closed). */
  command: string | null;
  exitCode: number | null;
  /** Path of the complete output when the environment spilled it. */
  outputRef?: string;
  /** Whether the command exited non-zero. */
  failed: boolean;
};

/** One text block, the shape a tool result's `output` channel takes. */
function textOutput(body: string): [{ type: "text"; text: string }] {
  return [{ type: "text", text: body }];
}

/** A bounded tail of a command's streamed output, so one noisy suite cannot flood the transcript. */
function outputTail(): { push(chunk: string): void; value(): string } {
  const lines: string[] = [];
  let pending = "";
  return {
    push(chunk: string): void {
      pending += chunk;
      const complete = pending.split("\n");
      pending = complete.pop() ?? "";
      for (const line of complete) {
        lines.push(line);
        if (lines.length > OUTPUT_TAIL_LINES) lines.shift();
      }
    },
    value(): string {
      const all = pending === "" ? [...lines] : [...lines, pending];
      return all.join("\n");
    },
  };
}

/** The typed fail-closed result: no command ran, and the model is told why. */
function noCommand(reason: string): {
  output: [{ type: "text"; text: string }];
  isError: true;
  details: RunTestsDetails;
} {
  return {
    output: textOutput(reason),
    isError: true,
    details: { command: null, exitCode: null, failed: true },
  };
}

export const RunTestsTool = defineTool({
  name: "run_tests",
  description:
    "Run the plan's declared test command in this phase's workspace and read the tail of its output. A progress check only: whether the tests fail appropriately is decided by a separate evidence check.",
  parameters: obj({
    timeoutMs: opt(num({ description: "Kill the command after this many milliseconds." })),
  }),
  replay: "safe",
  execute: async (args, api, context) => {
    const planId = planIdOfAgent(await api.agent(context));
    if (planId === undefined) {
      return noCommand("This conversation has no espec plan context, so there is no test command to run.");
    }
    const plan = await activePlan(api, planId, context);
    if (plan === undefined) {
      return noCommand(`Plan ${planId} is not committed, so there is no test command to run.`);
    }
    const command = plan.plan.capture?.command;
    if (command === undefined) {
      return noCommand(
        `The admitted plan ${planId} declares no capture command, so there is no test command to run.`,
      );
    }

    const env = api.env;
    if (env === undefined) {
      return {
        output: textOutput("This conversation has no workspace environment, so no command can run."),
        isError: true,
        details: { command, exitCode: null, failed: true },
      };
    }

    const tail = outputTail();
    const executed = await env.exec(
      command,
      {
        ...(args.timeoutMs === undefined ? {} : { timeout: args.timeoutMs }),
        spill: { afterBytes: 65_536, afterLines: 512 },
        onOutput: (chunk) => tail.push(chunk),
      },
      context,
    );

    if (!executed.ok) {
      return {
        output: textOutput(`The command could not run: ${executed.error.message}`),
        isError: true,
        details: { command, exitCode: null, failed: true },
      };
    }

    const { exitCode, spillPath } = executed.value;
    const details: RunTestsDetails = {
      command,
      exitCode,
      failed: exitCode !== 0,
      ...(spillPath === undefined ? {} : { outputRef: spillPath }),
    };
    return {
      output: textOutput([`exit code: ${exitCode}`, tail.value()].join("\n")),
      isError: exitCode !== 0,
      details,
    };
  },
});
