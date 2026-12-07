/**
 * GreenTask — the GREEN phase: a fresh task-owned conversation implements the approved plan, self-verifying
 * with capability-call progress checks.
 *
 * Why: GREEN owns its own worktree conversation and its own loop, so its result reaches the supervisor as a
 * child task's typed outcome rather than as shared mutable state (decision D2). The machine mirrors RED's:
 *
 *   brief   commit the attempt's conversation — a fork of the supervisor's previous GREEN run when a human
 *           routed one, a fork of this phase's own prior attempt afterwards, fresh otherwise (decision D1),
 *           with `SandboxDoc.fork: "current"` carrying the workspace — plus its sections, role pack, and
 *           instructions
 *   prompt  admit the GREEN prompt with a deterministic `requestId` and `notify`, then park sleeping on the
 *           built-in `SubmissionSettled` signal — no held invocation
 *   answer  read the settled submission; settle the typed session, retry in a fork on an unanswered attempt,
 *           or hand a human the failure once the budget is spent
 *
 * GREEN has **no evidence check children**. Its `run_tests` calls are capability calls by design (decision
 * D6): the agent iterates against them, they never reach a gate, and PROVE is the authoritative proof. The
 * only durable evidence GREEN adds is the audit wrap, which journals each tool call in this conversation.
 *
 * The conversation's context is the `espec-context` sections, and the plan section prefers
 * `JobDoc.approvedPlan` — so GREEN works from the version frozen at spec approval, not from a later
 * `PlanDoc` amendment (decision D4). A supervisor-level re-entry grants a fresh internal attempt budget:
 * the budget bounds one unattended run, so a human-sanctioned re-run starts a new one.
 *
 * Depends on: pi-durable's task DSL and `configure`, the state barrel's `SandboxDoc`/signal keys, the context
 * barrel's GREEN role pack and context sections. Consumers: the JobTask's `green` phase spawns it and joins
 * `GreenSession`.
 */
import {
  SubmissionSettled,
  configure,
  defineTask,
  type ConversationId,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { GREEN_INSTRUCTIONS, GreenRolePack, createEspecContext } from "../context/index.ts";
import { SandboxDoc, attemptSignalKey, type SandboxRef } from "../state/index.ts";
import type { CaptureSpec } from "./red.ts";

/** How many transcript entries the session summary reads; one GREEN attempt is far below this. */
const SUMMARY_ENTRY_LIMIT = 200;

export type GreenInput = {
  planId: string;
  /** The job's test command, named in the prompt and used by the agent's `run_tests` calls. */
  capture?: CaptureSpec;
  /**
   * The workspace the phase conversation's tools run in. Unresolved (`undefined`) until the composition root
   * assigns one; the environment callback then fails closed.
   */
  workspace?: SandboxRef;
  /**
   * The supervisor's previous GREEN conversation, when this task is a supervisor-level re-entry: the first
   * attempt forks it instead of starting fresh (decision D1: a fork branches the agent's own work).
   */
  forkOf?: ConversationId;
  /** The attempt counter's seed, from the supervisor's `attempts.green`; absent means the first run (1). */
  startAttempt?: number;
  /** A human instruction routed into this re-run; it is folded into every attempt prompt of the run. */
  feedback?: string;
};

/**
 * The checkpoint, one variant per phase, with the attempt as the task's own retry state. `forkOf` names the
 * conversation the next attempt branches from.
 */
export type GreenCheckpoint =
  | { phase: "brief"; attempt: number; forkOf?: ConversationId }
  | { phase: "prompt"; attempt: number; conversationId: ConversationId }
  | { phase: "answer"; attempt: number; conversationId: ConversationId; requestId: string };

/** What one attempt did, read from its own committed transcript: edited files and model turns. */
export type GreenSummary = {
  /** Paths named by `write`/`edit` calls, in first-seen order. */
  filesTouched: string[];
  /** Assistant turns the conversation committed. */
  turns: number;
};

/** The receipt the supervisor joins: GREEN implemented the plan in a specific conversation. */
export type GreenSession = {
  planId: string;
  attempt: number;
  /** The agent answered and its work is ready for PROVE; GREEN's own checks are not the verdict. */
  implemented: boolean;
  /** The phase conversation of the attempt that answered; the JobDoc run registry's other half. */
  conversationId: ConversationId;
  /** The deterministic requestId of that attempt's submission. */
  requestId: string;
  summary: GreenSummary;
};

/** Attempts one GREEN phase spends before it asks a human to look: small on purpose. */
export const GREEN_ATTEMPT_BUDGET = 2;

/** The requestId of one attempt's submission; derived from the plan and the attempt, never random. */
function greenRequestId(planId: string, attempt: number): string {
  return `espec.green:${planId}:${attempt}`;
}

/** What GREEN is asked, as deterministic structured input extracted by the workflow (never history). */
function greenPrompt(planId: string, attempt: number, startAttempt: number, feedback: string | undefined): string {
  const opening =
    attempt === startAttempt
      ? `Implement the approved plan "${planId}" in this phase's workspace.`
      : `Attempt ${attempt}: the conversation above is your previous attempt, which did not complete. Continue implementing the approved plan from where it stopped.`;
  return [
    opening,
    "The plan is the `espec-plan` section — the version frozen at spec approval, not a later amendment — and the",
    "job's receipts are the `espec-job` section.",
    "Read the code first, then use `write` and `edit` for the plan's steps. Use `run_tests` — it runs the plan's",
    "declared test command — as you go; do not stop while the suite is failing. Do not run git, commit, push, or change",
    "files outside the plan.",
    "Finish your turn with a short report of the files you changed and the final test result.",
    ...(feedback === undefined
      ? []
      : ["", `A human reviewed the previous run and left this instruction for this one: ${feedback}`]),
  ].join("\n");
}

/** The agent instructions of the GREEN conversation: the pack's role text plus the job's own command. */
function greenInstructions(command: string | undefined): string {
  if (command === undefined) {
    return [
      GREEN_INSTRUCTIONS,
      "",
      "The job declares no test command; verify with the tools you have and report what you ran.",
    ].join("\n");
  }
  return [GREEN_INSTRUCTIONS, "", `The job's test command is: ${command}. \`run_tests\` runs exactly that command.`].join(
    "\n",
  );
}

/**
 * Create the attempt's conversation in the creating commit: fresh on the first attempt, a fork of this
 * phase's own last conversation otherwise (decision D1). A fork inherits the workspace with
 * `SandboxDoc.fork: "current"`; only a fresh conversation writes the document.
 */
async function createAttemptConversation(
  tx: Tx,
  taskId: TaskId,
  planId: string,
  forkOf: ConversationId | undefined,
  input: GreenInput,
  now: number,
): Promise<ConversationId> {
  const ownership = { kind: "task", taskId } as const;
  const conversationId =
    forkOf === undefined
      ? (await tx.createConversation({ ownership })).id
      : await forkFromLatestEntry(tx, forkOf, taskId);

  await configure(tx, conversationId, {
    extensions: [createEspecContext(planId), GreenRolePack],
    tools: [...(GreenRolePack.tools ?? [])],
    instructions: greenInstructions(input.capture?.command),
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
    throw new Error(`GREEN: conversation ${parent} has no entry to fork from`);
  }
  return (await tx.forkConversation(parent, at, { ownership: { kind: "task", taskId } })).id;
}

/** Read the attempt's own transcript for what it changed and how many turns it took. */
async function sessionSummary(tx: Tx, conversationId: ConversationId): Promise<GreenSummary> {
  const page = await tx.scanEntries({ conversationId, order: "ascending" }, SUMMARY_ENTRY_LIMIT);
  const files = new Set<string>();
  let turns = 0;
  for (const entry of page.items) {
    if (entry.kind !== "pi.assistant") continue;
    turns += 1;
    for (const message of entry.model ?? []) {
      if (message.role !== "assistant") continue;
      for (const part of message.content) {
        if (part.type !== "toolCall" || (part.name !== "write" && part.name !== "edit")) continue;
        const path = part.arguments["path"];
        if (typeof path === "string") files.add(path);
      }
    }
  }
  return { filesTouched: [...files], turns };
}

export const GreenTask = defineTask<GreenInput, GreenCheckpoint, GreenSession>({
  name: "espec.green",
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
      const now = runtime.now();
      await runtime.commit(async (tx) => {
        const conversationId = await createAttemptConversation(tx, task.id, planId, forkOf, task.input, now);
        return { status: "running", checkpoint: { phase: "prompt", attempt, conversationId } };
      }, context);
    },

    /** Admit the GREEN prompt with a deterministic requestId, then sleep until the submission settles. */
    prompt: async (task, runtime, context) => {
      const planId = task.input.planId;
      const { attempt, conversationId } = task.state.checkpoint;
      const requestId = greenRequestId(planId, attempt);
      const key = attemptSignalKey(planId, attempt);
      const conversation = await runtime.conversation(conversationId, context);
      if (conversation === undefined) {
        throw new Error(`GREEN: conversation ${conversationId} of attempt ${attempt} is missing`);
      }
      // A rerun after a crash re-admits with the same requestId, which returns the existing submission
      // without writing; the notification reaches the task even before it sleeps.
      await conversation.submit(
        {
          type: "input",
          content: greenPrompt(planId, attempt, task.input.startAttempt ?? 1, task.input.feedback),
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

    /** Read the settled answer: settle, retry in a fork, or fail once the attempt budget is spent. */
    answer: async (task, runtime, context) => {
      const planId = task.input.planId;
      const checkpoint = task.state.checkpoint;
      const key = attemptSignalKey(planId, checkpoint.attempt);
      const settled = await runtime.readSignal(SubmissionSettled, key, context);
      if (settled?.kind !== "value") {
        // Unreachable on a normal wake: the sleep only wakes on this key. Re-sleeping on the same attempt's consumed
        // key would be refused by the engine, so fault with the invariant the corrupt checkpoint violated.
        throw new Error(
          `espec.green ${task.id}: woke at phase answer (attempt ${checkpoint.attempt}) without a settled value — session state is inconsistent`,
        );
      }
      if (settled.value.requestId !== checkpoint.requestId) {
        throw new Error(`GREEN: attempt ${checkpoint.attempt} woke on ${String(settled.value.requestId)}`);
      }

      if (settled.value.status === "done") {
        await runtime.commit(async (tx) => {
          const summary = await sessionSummary(tx, checkpoint.conversationId);
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: {
                planId,
                attempt: checkpoint.attempt,
                implemented: true,
                conversationId: checkpoint.conversationId,
                requestId: checkpoint.requestId,
                summary,
              },
            },
          };
        }, context);
        return;
      }

      // The budget bounds this run, not the phase's lifetime: a re-entry seeded at attempt 3 still gets a full
      // budget, so the comparison is attempts spent in this run, not the absolute counter.
      const spent = checkpoint.attempt - (task.input.startAttempt ?? 1) + 1;
      if (spent < GREEN_ATTEMPT_BUDGET) {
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
              message: `GREEN conversation of attempt ${checkpoint.attempt} was not answered: ${settled.value.reason}; a human decides what happens next`,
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
    const stored = input as GreenInput;
    const storedCheckpoint = checkpoint as GreenCheckpoint;
    const existingAttempt = "attempt" in storedCheckpoint ? storedCheckpoint.attempt : 1;
    return {
      input: { ...stored, startAttempt: stored.startAttempt ?? existingAttempt },
      checkpoint: { ...storedCheckpoint },
    };
  },
});
