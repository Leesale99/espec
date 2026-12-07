/**
 * RedTask — the RED phase: a fresh task-owned conversation writes failing tests, and an evidence
 * check child judges whether they fail appropriately.
 *
 * Why: RED's receipt is what a human approves at the spec gate, so it must be a task whose terminal
 * outcome is journaled before the supervisor can read it (decision D6). The attempt machine is this
 * task's own checkpoint, never fields on `JobDoc` (decision D2):
 *
 *   brief   commit the attempt's conversation — fresh on the first attempt, a fork of this phase's
 *           own prior conversation afterwards (decision D1), plus its role pack and `SandboxDoc`
 *           prompt  admit the RED prompt with a deterministic `requestId` and `notify`, then park
 *           sleeping on the built-in `SubmissionSettled` signal — no held invocation
 *   answer  read the settled submission, spawn the capture check inside the phase conversation,
 *           join its outcome, and either settle, retry, or hand a human the failure
 *
 * The capture check is conversation-owned **in the RED conversation**, not an ownership-tree child of
 * this task: pi-durable 1.8.0 requires a child task to live in its owner's conversation, and this task
 * lives in the job's conversation while the RED conversation is the one it owns. Conversation
 * ownership keeps the abort cascade (job → RED → its conversation → its checks) and, crucially, makes
 * `runtime.env()` in the check resolve the phase's own `SandboxDoc`, so the command runs in the phase
 * workspace (decision D6).
 *
 * External effects happen only where a phase runs between commits: this task makes none of its own
 * (the check runs the only command). Reads inside commits go through `tx`. A supervisor-level re-entry
 * grants a fresh internal attempt budget: the budget bounds one unattended run, so a human-sanctioned
 * re-run starts a new one instead of inheriting the failed run's spent attempts.
 *
 * Depends on: pi-durable's task DSL and `configure`, the state barrel's `SandboxDoc`/signal keys,
 * the context barrel's RED role pack and context sections, and the capture check beside it.
 * Consumers: the JobTask's `red` phase spawns it and joins `RedCapture`.
 */
import {
  SubmissionSettled,
  configure,
  defineTask,
  type ConversationId,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { RED_INSTRUCTIONS, RedRolePack, createEspecContext } from "../context/index.ts";
import { SandboxDoc, attemptSignalKey, type SandboxRef } from "../state/index.ts";
import { CaptureTask, type CaptureResult } from "./checks/index.ts";

/** How the attempt loop is configured: the suite the capture check runs, and how a failure is spotted. */
export type CaptureSpec = {
  /** The test command, handed to the check as typed input. */
  command: string;
  /** Line pattern marking a failing test; the check defaults to TAP. */
  failurePattern?: string;
};

export type RedInput = {
  planId: string;
  /**
   * The capture the phase's attempts are judged by, threaded from the admitted plan. Without one RED
   * fails closed: no command means no evidence, and no default is invented on the human's behalf.
   */
  capture?: CaptureSpec;
  /**
   * The workspace the phase conversation's tools run in. Unresolved (`undefined`) until the
   * composition root assigns one; the environment callback must then fail closed.
   */
  workspace?: SandboxRef;
  /**
   * The supervisor's previous RED conversation, when this task is a supervisor-level re-entry: the first
   * attempt forks it instead of starting fresh (decision D1: a fork branches the agent's own work).
   */
  forkOf?: ConversationId;
  /** The attempt counter's seed, from the supervisor's `attempts.red`; absent means the first run (1). */
  startAttempt?: number;
  /** A human instruction routed into this re-run; it is folded into every attempt prompt of the run. */
  feedback?: string;
};

/**
 * The checkpoint, one variant per phase, with the attempt as the task's own retry state. `forkOf`
 * names the conversation the next attempt branches from; `check` is the spawn/join marker of the
 * evidence check, committed together with its creation so a restart cannot duplicate it.
 */export type RedCheckpoint =
  | { phase: "brief"; attempt: number; forkOf?: ConversationId }
  | { phase: "prompt"; attempt: number; conversationId: ConversationId }
  | {
      phase: "answer";
      attempt: number;
      conversationId: ConversationId;
      requestId: string;
      check?: TaskId<CaptureResult>;
    };

/** The receipt the supervisor joins: RED did (or did not) capture the plan's behaviour as failing tests. */
export type RedCapture = {
  planId: string;
  attempt: number;
  captured: boolean;
  /** The phase conversation of the attempt that captured the evidence; the JobDoc run registry's other half. */
  conversationId: ConversationId;
  /** The deterministic requestId of that attempt's submission. */
  requestId: string;
};

/** Attempts one RED phase spends before it asks a human to look: small on purpose. */
export const RED_ATTEMPT_BUDGET = 2;

/** The requestId of one attempt's submission; derived from the plan and the attempt, never random. */
function redRequestId(planId: string, attempt: number): string {
  return `espec.red:${planId}:${attempt}`;
}

/** What RED is asked, as deterministic structured input extracted by the workflow (never history). */
function redPrompt(planId: string, attempt: number, startAttempt: number, feedback: string | undefined): string {
  const opening =
    attempt === startAttempt
      ? `Write the failing tests for plan "${planId}".`
      : `Attempt ${attempt}: the slice of this conversation above is your previous attempt, whose capture check did not show tests failing for the plan's reason. Continue from there and fix the tests.`;
  return [
    opening,
    "The committed plan is the `espec-plan` section and the job's receipts are `espec-job`.",
    "Write tests only; do not change the implementation. The suite must fail because the behaviour the plan asks for",
    "is missing.",
    ...(feedback === undefined
      ? []
      : ["", `A human reviewed the previous run and left this instruction for this one: ${feedback}`]),
  ].join("\n");
}

/** The agent instructions of the RED conversation: the pack's role text plus the job's own command. */
function redInstructions(command: string): string {
  return [RED_INSTRUCTIONS, "", `The job's test command is: ${command}. \`run_tests\` runs exactly that command.`].join(
    "\n",
  );
}

/**
 * Create the attempt's conversation in the creating commit: fresh on the first attempt, a fork of
 * this phase's own last conversation otherwise (decision D1). A fork inherits the workspace with
 * `SandboxDoc.fork: "current"`; only a fresh conversation writes the document.
 */
async function createAttemptConversation(
  tx: Tx,
  taskId: TaskId,
  planId: string,
  forkOf: ConversationId | undefined,
  input: RedInput,
  now: number,
  command: string,
): Promise<ConversationId> {
  const ownership = { kind: "task", taskId } as const;
  const conversationId =
    forkOf === undefined
      ? (await tx.createConversation({ ownership })).id
      : await forkFromLatestEntry(tx, forkOf, taskId);

  await configure(tx, conversationId, {
    extensions: [createEspecContext(planId), RedRolePack],
    tools: [...(RedRolePack.tools ?? [])],
    instructions: redInstructions(command),
  });

  if (forkOf === undefined) {
    const sandbox = await tx.doc(SandboxDoc, conversationId);
    sandbox.ref = input.workspace ?? null;
    sandbox.createdAt = now;
  }
  return conversationId;
}

/** Fork a conversation at its newest visible entry; the branch point is the attempt it inherits. */
async function forkFromLatestEntry(tx: Tx, parent: ConversationId, taskId: TaskId): Promise<ConversationId> {
  const at = await tx.latestEntryId(parent);
  if (at === undefined) {
    throw new Error(`RED: conversation ${parent} has no entry to fork from`);
  }
  return (await tx.forkConversation(parent, at, { ownership: { kind: "task", taskId } })).id;
}

export const RedTask = defineTask<RedInput, RedCheckpoint, RedCapture>({
  name: "espec.red",
  version: 2,
  initial: (input) => ({ phase: "brief", attempt: input.startAttempt ?? 1 }),
  phases: {
    /** Commit the attempt's conversation and its agent shape, then move on to prompting it. */
    brief: async (task, runtime, context) => {
      const planId = task.input.planId;
      const { attempt } = task.state.checkpoint;
      // The initial checkpoint is seeded from the supervisor's counter; an internal retry overrides it. The first
      // attempt of a supervisor-level re-entry forks the conversation that run was handed; later attempts fork
      // this task's own previous attempt.
      const forkOf = task.state.checkpoint.forkOf ?? task.input.forkOf;
      const capture = task.input.capture;
      if (capture === undefined) {
        // No command means no evidence, so nothing may run: a plan that declares no capture fails closed here
        // instead of inheriting some ambient default the human never approved.
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "failed",
              error: {
                message: "RED has no capture command: the admitted plan declares none",
                detail: { planId },
              },
            },
          }),
          context,
        );
        return;
      }
      const now = runtime.now();
      await runtime.commit(async (tx) => {
        const conversationId = await createAttemptConversation(
          tx,
          task.id,
          planId,
          forkOf,
          task.input,
          now,
          capture.command,
        );
        return { status: "running", checkpoint: { phase: "prompt", attempt, conversationId } };
      }, context);
    },

    /** Admit the RED prompt with a deterministic requestId, then sleep until the submission settles. */
    prompt: async (task, runtime, context) => {
      const planId = task.input.planId;
      const { attempt, conversationId } = task.state.checkpoint;
      const requestId = redRequestId(planId, attempt);
      const key = attemptSignalKey(planId, attempt);
      const conversation = await runtime.conversation(conversationId, context);
      if (conversation === undefined) {
        throw new Error(`RED: conversation ${conversationId} of attempt ${attempt} is missing`);
      }
      // A rerun after a crash re-admits with the same requestId, which returns the existing
      // submission without writing; the notification reaches the task even before it sleeps.
      await conversation.submit(
        {
          type: "input",
          content: redPrompt(planId, attempt, task.input.startAttempt ?? 1, task.input.feedback),
          requestId,
          notify: { taskId: task.id, key },
        },
        context,
      );
      await runtime.commit(
        () => ({
          status: "sleeping",
          checkpoint: { phase: "answer", attempt, conversationId, requestId },
          signals: [SubmissionSettled.key(key)],
        }),
        context,
      );
    },

    /** Read the settled answer, then spawn the capture check (and later join it). */
    answer: async (task, runtime, context) => {
      const planId = task.input.planId;
      const checkpoint = task.state.checkpoint;
      const key = attemptSignalKey(planId, checkpoint.attempt);

      if (checkpoint.check === undefined) {
        const settled = await runtime.readSignal(SubmissionSettled, key, context);
        if (settled?.kind !== "value") {
          // Unreachable on a normal wake: the sleep only wakes on this key. Re-sleeping on the same attempt's consumed
          // key would be refused by the engine, so fault with the invariant the corrupt checkpoint violated.
          throw new Error(
            `espec.red ${task.id}: woke at phase answer (attempt ${checkpoint.attempt}) without a settled value — session state is inconsistent`,
          );
        }
        if (settled.value.requestId !== checkpoint.requestId) {
          throw new Error(`RED: attempt ${checkpoint.attempt} woke on ${String(settled.value.requestId)}`);
        }
        if (settled.value.status !== "done") {
          const settledAnswer = settled.value;
          await runtime.commit(
            () => ({
              status: "terminal",
              outcome: {
                status: "failed",
                error: {
                  message: `RED conversation of attempt ${checkpoint.attempt} was not answered: ${settledAnswer.reason}`,
                  detail: {
                    planId,
                    attempt: checkpoint.attempt,
                    requestId: checkpoint.requestId,
                    conversationId: checkpoint.conversationId,
                  },
                },
              },
            }),
            context,
          );
          return;
        }

        const capture = task.input.capture;
        if (capture === undefined) {
          throw new Error(`RED: attempt ${checkpoint.attempt} reached its capture check without a command`);
        }
        await runtime.commit(async (tx) => {
          const check = await tx.createTask(
            CaptureTask,
            {
              planId,
              attempt: checkpoint.attempt,
              command: capture.command,
              ...(capture.failurePattern === undefined ? {} : { failurePattern: capture.failurePattern }),
            },
            // Conversation-owned in the phase conversation: that conversation is what the check's
            // environment resolves through, and RED's abort cascade reaches it through ownership.
            { ownership: { kind: "conversation" }, conversationId: checkpoint.conversationId },
          );
          return {
            status: "waiting",
            checkpoint: { ...checkpoint, check },
            on: [check],
            policy: "allSettled",
          };
        }, context);
        return;
      }

      const check = checkpoint.check;
      const [outcome] = await runtime.outcomes([check], context);
      if (outcome === undefined || outcome.status !== "completed") {
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "failed",
              error: {
                message: `The RED capture check of attempt ${checkpoint.attempt} did not complete`,
                detail: {
                  planId,
                  attempt: checkpoint.attempt,
                  check,
                  conversationId: checkpoint.conversationId,
                },
              },
            },
          }),
          context,
        );
        return;
      }

      const evidence = outcome.result;
      if (evidence.matchedSpec) {
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: {
              status: "completed",
              result: {
                planId,
                attempt: checkpoint.attempt,
                captured: true,
                conversationId: checkpoint.conversationId,
                requestId: checkpoint.requestId,
              },
            },
          }),
          context,
        );
        return;
      }

      // The budget bounds this run, not the phase's lifetime: a re-entry seeded at attempt 3 still gets a full
      // budget, so the comparison is attempts spent in this run, not the absolute counter.
      const spent = checkpoint.attempt - (task.input.startAttempt ?? 1) + 1;
      if (spent < RED_ATTEMPT_BUDGET) {
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint: {
              phase: "brief",
              attempt: checkpoint.attempt + 1,
              forkOf: checkpoint.conversationId,
            },
          }),
          context,
        );
        return;
      }

      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: {
            status: "failed",
            error: {
              message: `RED captured no failing-test evidence in ${checkpoint.attempt} attempts; a human decides what happens next`,
              detail: {
                planId,
                attempt: checkpoint.attempt,
                conversationId: checkpoint.conversationId,
                failures: evidence.failures,
                matchedSpec: evidence.matchedSpec,
              },
            },
          },
        }),
        context,
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
  /**
   * Version 2 adds the supervisor seed and routing fields. A parked version-1 input gets its attempt counter from
   * the checkpoint it already reached (the run it is in), and no fork point or feedback: those fields did not
   * exist, so inventing one would be a lie about the run's history.
   */
  migrate: (input, checkpoint) => {
    const stored = input as RedInput;
    const storedCheckpoint = checkpoint as RedCheckpoint;
    const existingAttempt = "attempt" in storedCheckpoint ? storedCheckpoint.attempt : 1;
    return {
      input: { ...stored, startAttempt: stored.startAttempt ?? existingAttempt },
      checkpoint: { ...storedCheckpoint },
    };
  },
});
