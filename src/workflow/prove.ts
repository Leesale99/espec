/**
 * ProveTask — the PROVE phase child, and the sole writer of ProofDoc.
 *
 * Why: PROVE has no agent; its authority is the journaled outcome of evidence checks, so the verdict must be a
 * committed document a gate reads as a receipt instead of recomputing (decisions D4/D6). This task composes that
 * evidence from one command check per plan-declared check and writes the real `ProofDoc` — every check outcome of
 * the attempt plus the verdict — in the last commit before it settles.
 *
 * The checks are **conversation-owned in the GREEN phase conversation**, not children of this task: pi-durable
 * 1.8.0 requires a child task to live in its owner's conversation, and this task lives in the job's conversation.
 * Conversation ownership keeps the abort cascade (job → GREEN → its conversation → its checks) and, crucially,
 * makes `runtime.env()` inside a check resolve the phase's worktree, so the commands run where the work happened.
 *
 * Composition follows the plan's modes (decision D6). The engine's own wait policies cannot express this:
 * `policy: "failFast"` is refused for tasks the waiter does not own (1.8.0 validates ownership), and it triggers
 * on a *task* failure, while a check that exits nonzero is a completed task carrying `passed: false` — its failure
 * is domain evidence the ProofDoc must keep. So the fail-fast group is sequenced one `allSettled` wait at a time
 * and the composition skips the rest of that group on the first failure; the `allSettled` group runs as one wait,
 * because its evidence is independent and a human reading a failed proof needs all of it.
 *
 * Depends on: pi-durable's task DSL, the state barrel's ProofDoc/ProofEvent vocabulary and plan check type, the
 * command check beside it, and RED's capture spec for the fallback suite. Consumers: the JobTask's `prove` phase
 * spawns it and joins `ProveResult`; the promote gate and phase sections read ProofDoc.
 */
import { defineTask, type ConversationId, type TaskId, type TaskOutcome, type Tx } from "@earendil-works/pi-durable";
import {
  ProofDoc,
  ProofEvent,
  type CheckOutcome,
  type PlanProveCheck,
  type ProofVerdict,
} from "../state/index.ts";
import { CommandCheckTask, type CommandCheckResult } from "./checks/index.ts";
import type { CaptureSpec } from "./red.ts";

/** A plan-declared check with its mode resolved: the shape the composition actually runs. */
type NormalizedCheck = { name: string; command: string; mode: "failFast" | "allSettled" };

/** The fallback check's name when a plan declares no suite of its own. */
const FALLBACK_CHECK_NAME = "capture";

export type ProveInput = {
  planId: string;
  /** The prove attempt this evidence belongs to; the ProofDoc journals it with every outcome. */
  attempt: number;
  /**
   * The GREEN phase conversation. The checks are conversation-owned there so their environment resolves the
   * worktree the plan was implemented in.
   */
  conversationId: ConversationId;
  /** The plan's evidence suite, in plan order. Absent falls back to re-running the plan's capture command. */
  suite?: readonly PlanProveCheck[];
  /** The plan's test command: the only source of a fallback suite, so every plan with a capture gets a proof. */
  capture?: CaptureSpec;
};

/**
 * The checkpoint, one variant per composition step. `created` is the ordered list of journaled checks (fail-fast
 * first, then independent evidence); `skipped` names the fail-fast checks short-circuiting never created. Both are
 * committed with every transition, so a restart resumes the composition instead of repeating a command.
 */
export type ProveCheckpoint =
  | { phase: "suite" }
  | {
      phase: "failFast";
      index: number;
      created: readonly TaskId<CommandCheckResult>[];
      skipped: readonly string[];
      child?: TaskId<CommandCheckResult>;
    }
  | {
      phase: "allSettled";
      created: readonly TaskId<CommandCheckResult>[];
      skipped: readonly string[];
      children?: readonly TaskId<CommandCheckResult>[];
    }
  | { phase: "verdict"; created: readonly TaskId<CommandCheckResult>[]; skipped: readonly string[] };

/** What the supervisor joins: the verdict the ProofDoc receipt holds, and how much evidence stands behind it. */
export type ProveResult = {
  planId: string;
  attempt: number;
  verdict: ProofVerdict;
  /** Journaled check outcomes this attempt recorded, skipped ones included. */
  checks: number;
};

/**
 * The suite PROVE runs, split by mode and kept in plan order: the plan's own checks, or one check re-running the
 * capture command so an admitted plan without a suite still gets a proof. `undefined` means there is nothing to
 * run and the proof can only be inconclusive.
 */
function evidenceSuite(input: ProveInput): { failFast: NormalizedCheck[]; allSettled: NormalizedCheck[] } | undefined {
  const declared: readonly PlanProveCheck[] =
    input.suite !== undefined && input.suite.length > 0
      ? input.suite
      : input.capture === undefined
        ? []
        : [{ name: FALLBACK_CHECK_NAME, command: input.capture.command, mode: "allSettled" }];
  if (declared.length === 0) return undefined;

  const checks: NormalizedCheck[] = declared.map((check) => ({
    name: check.name,
    command: check.command,
    mode: check.mode ?? "allSettled",
  }));
  return {
    failFast: checks.filter((check) => check.mode === "failFast"),
    allSettled: checks.filter((check) => check.mode === "allSettled"),
  };
}

/**
 * Create one check in the GREEN phase conversation. `tx.createTask()` and the wait that joins it are committed
 * together, so a restart never creates a second check for the same step. The check's own command may be re-run by
 * its task after a crash; that is safe because check commands must be idempotent verification (see skeleton.ts).
 */
function createCheck(tx: Tx, input: ProveInput, check: NormalizedCheck): Promise<TaskId<CommandCheckResult>> {
  return tx.createTask(
    CommandCheckTask,
    { planId: input.planId, attempt: input.attempt, name: check.name, command: check.command },
    { ownership: { kind: "conversation" }, conversationId: input.conversationId },
  );
}

/** One check's ProofDoc entry, from the outcome its task journaled. */
function checkOutcome(outcome: TaskOutcome<CommandCheckResult>, attempt: number, at: number): CheckOutcome {
  const result = outcome.status === "completed" ? outcome.result : undefined;
  if (result === undefined) {
    // A check task that did not complete is missing evidence, not a pass: the verdict must say so.
    return { check: "espec.check.command", attempt, status: "failed", at };
  }
  return {
    check: result.name,
    attempt,
    status: result.passed ? "passed" : "failed",
    command: result.command,
    exitCode: result.exitCode,
    ...(result.outputRef === undefined ? {} : { outputRef: result.outputRef }),
    at,
  };
}

export const ProveTask = defineTask<ProveInput, ProveCheckpoint, ProveResult>({
  name: "espec.prove",
  version: 1,
  initial: () => ({ phase: "suite" }),
  phases: {
    /**
     * Fix the suite and open the composition. With neither a declared suite nor a capture command there is nothing
     * to prove, so the proof is recorded as inconclusive rather than invented.
     */
    suite: async (task, runtime, context) => {
      const input = task.input;
      const suite = evidenceSuite(input);
      if (suite === undefined) {
        const at = runtime.now();
        await runtime.commit(async (tx) => {
          const proof = await tx.doc(ProofDoc, input.planId, { planId: input.planId });
          proof.verdict = { verdict: "inconclusive", attempt: input.attempt, at };
          await tx.appendEntry(ProofEvent, runtime.conversationId, {
            data: { planId: input.planId, verdict: "inconclusive", attempt: input.attempt, at },
          });
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: { planId: input.planId, attempt: input.attempt, verdict: "inconclusive", checks: 0 },
            },
          };
        }, context);
        return;
      }
      await runtime.commit(
        () => ({
          status: "running",
          checkpoint: { phase: "failFast", index: 0, created: [], skipped: [] },
        }),
        context,
      );
    },

    /** Run the fail-fast group one check at a time; the first failure skips whatever of that group is left. */
    failFast: async (task, runtime, context) => {
      const checkpoint = task.state.checkpoint;
      const checks = evidenceSuite(task.input)?.failFast ?? [];

      if (checkpoint.index >= checks.length) {
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint: { phase: "allSettled", created: checkpoint.created, skipped: checkpoint.skipped },
          }),
          context,
        );
        return;
      }

      const check = checks[checkpoint.index];
      if (check === undefined) throw new Error(`PROVE: fail-fast check ${checkpoint.index} vanished`);

      if (checkpoint.child === undefined) {
        await runtime.commit(async (tx) => {
          const child = await createCheck(tx, task.input, check);
          return {
            status: "waiting",
            checkpoint: { ...checkpoint, created: [...checkpoint.created, child], child },
            on: [child],
            policy: "allSettled",
          };
        }, context);
        return;
      }

      const [outcome] = await runtime.outcomes([checkpoint.child], context);
      const passed = outcome?.status === "completed" && outcome.result.passed;
      if (passed) {
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint: {
              phase: "failFast",
              index: checkpoint.index + 1,
              created: checkpoint.created,
              skipped: checkpoint.skipped,
            },
          }),
          context,
        );
        return;
      }

      // Short-circuit: the rest of the fail-fast group is never created, and the ProofDoc records it as skipped.
      const skipped = [
        ...checkpoint.skipped,
        ...checks.slice(checkpoint.index + 1).map((remaining) => remaining.name),
      ];
      await runtime.commit(
        () => ({
          status: "running",
          checkpoint: { phase: "allSettled", created: checkpoint.created, skipped },
        }),
        context,
      );
    },

    /** Run the independent evidence as one wait: its outcomes accumulate whatever the fail-fast group did. */
    allSettled: async (task, runtime, context) => {
      const checkpoint = task.state.checkpoint;
      const checks = evidenceSuite(task.input)?.allSettled ?? [];

      if (checkpoint.children === undefined) {
        if (checks.length === 0) {
          await runtime.commit(
            () => ({
              status: "running",
              checkpoint: { phase: "verdict", created: checkpoint.created, skipped: checkpoint.skipped },
            }),
            context,
          );
          return;
        }
        await runtime.commit(async (tx) => {
          const children: TaskId<CommandCheckResult>[] = [];
          for (const check of checks) children.push(await createCheck(tx, task.input, check));
          return {
            status: "waiting",
            checkpoint: {
              phase: "allSettled",
              created: [...checkpoint.created, ...children],
              skipped: checkpoint.skipped,
              children,
            },
            on: children,
            policy: "allSettled",
          };
        }, context);
        return;
      }

      await runtime.commit(
        () => ({
          status: "running",
          checkpoint: { phase: "verdict", created: checkpoint.created, skipped: checkpoint.skipped },
        }),
        context,
      );
    },

    /**
     * Write the proof and settle with the verdict: every journaled check outcome of the attempt, the skipped
     * fail-fast names, and the verdict itself, all in the last commit this task makes.
     */
    verdict: async (task, runtime, context) => {
      const input = task.input;
      const checkpoint = task.state.checkpoint;
      const outcomes = await runtime.outcomes(checkpoint.created, context);
      const at = runtime.now();

      const journaled = outcomes.map((outcome) => checkOutcome(outcome, input.attempt, at));
      const skipped: CheckOutcome[] = checkpoint.skipped.map((name) => ({
        check: name,
        attempt: input.attempt,
        status: "skipped",
        at,
      }));
      const checks = [...journaled, ...skipped];
      const verdict: ProofVerdict = checks.every((check) => check.status === "passed") ? "passed" : "failed";

      await runtime.commit(async (tx) => {
        const proof = await tx.doc(ProofDoc, input.planId, { planId: input.planId });
        proof.checks.push(...checks);
        proof.verdict = { verdict, attempt: input.attempt, at };
        await tx.appendEntry(ProofEvent, runtime.conversationId, {
          data: { planId: input.planId, verdict, attempt: input.attempt, at },
        });
        return {
          status: "terminal",
          outcome: {
            status: "completed",
            result: { planId: input.planId, attempt: input.attempt, verdict, checks: checks.length },
          },
        };
      }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
  /** Version 1 is the first definition; a bump replaces these casts with a real conversion. */
  migrate: (input, checkpoint) => ({
    input: input as unknown as ProveInput,
    checkpoint: checkpoint as ProveCheckpoint,
  }),
});
