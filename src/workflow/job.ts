/**
 * JobTask — the supervisor: one durable state machine holding every gate and every spawn/join decision.
 *
 * Why: gates must be typed signals and every spawned phase must be joined on its journaled outcome, so policy
 * lives in exactly one task while phase tasks own their own work (decision D2). Its commits — including those its
 * `phase-runs` and `needs-human` helpers perform on its behalf — are the sole writes of JobDoc: each phase commits
 * its gate receipt or run bookkeeping in the very commit that stores the next state, and the spec gate reads the
 * plan inside the commit that freezes it verbatim, which makes a running job immune to a later `amendPlan`
 * (decision D4) even when the amendment races the approval.
 *
 * Every phase is one of two shapes. A **gate** commits `{ status: "sleeping", signals: [...] }` on a
 * deterministic signal key and reads that signal with `runtime.readSignal()` on wake. Its first entry sleeps on the
 * plan key; a gate a human re-opened sleeps on an entry-scoped key, and the verb that answers it derives the same
 * key from the same receipt. A **spawn/join** phase creates a child and parks `waiting` in the same commit through
 * `phase-runs`, so creation and the wait are atomic; after the wake it reads the child's outcome and decides:
 * advance, park for a human, or finish. `terminal` is an outcome, not a phase, so it is absent from the checkpoint
 * union. A join also records the receipt it joined (the PROVE verdict, the PROMOTE receipt): a parked human gets
 * evidence by reference, never recomputed.
 *
 * The `needs-human` handler is the park's router. It writes one typed receipt (a retry scope or a human
 * instruction, both with the next round) and returns to the phase the park recorded: a phase re-runs, a spec gate
 * re-opens at its next entry, and a promotion handler re-checks its prerequisites (failing closed into a park if
 * they are still missing).
 *
 * Depends on: the state barrel's JobDoc/PlanDoc/signal vocabulary and the phase task definitions beside it.
 * Consumers: the composition root's `commitPlan` verb creates it; projections watch it via the task graph.
 */
import { defineTask, type TaskId } from "@earendil-works/pi-durable";
import {
  ABSENT_PLAN_SEED,
  HumanIntervention,
  JobDoc,
  PlanDoc,
  PromoteRequest,
  ProofDoc,
  RetryRequest,
  SpecApproval,
  StartRequest,
  isUncommittedPlan,
  planSignalKey,
  type GateReceipt,
  type JobOutcome,
  type JobPhase,
  type PlanProveCheck,
} from "../state/index.ts";
import { GreenTask, type GreenSession } from "./green.ts";
import {
  gateEntryKey,
  humanKey,
  needsHumanSleep,
  nextEntry,
  normalizeNeedsHumanCheckpoint,
  parkForHuman,
  retryKey,
  routeParkedJob,
  routedFeedback,
} from "./needs-human.ts";
import {
  advancePhase,
  joinOrPark,
  latestConversation,
  phaseFacts,
  spawnPhase,
  type PhaseFacts,
} from "./phase-runs.ts";
import { PromoteTask, type PromoteResult } from "./promote.ts";
import { ProveTask, type ProveResult } from "./prove.ts";
import { RedTask, type RedCapture } from "./red.ts";

/**
 * The one input of a job: the plan-derived facts every phase run is handed, plus the evidence suite only PROVE
 * reads. The composition root builds this at admission, so no phase reads PlanDoc for policy the plan declared.
 */
export type JobInput = PhaseFacts & {
  /** The plan's evidence suite, threaded to PROVE (absent falls back to the capture command). */
  prove?: readonly PlanProveCheck[];
};

/** A phase the job itself runs. `terminal` is committed as an outcome, so it is not one. */
export type JobPhaseName = Exclude<JobPhase, "terminal">;

/**
 * The job's checkpoint, one variant per phase. The `child` field is the spawn/join marker: absent means "spawn
 * the phase child", present means "wake joined a child, read its outcome". It is committed together with the
 * child's creation, so a restart can never create a duplicate child; a restart after the join re-reads the
 * same journaled outcome, which is idempotent.
 */
export type JobCheckpoint =
  | { phase: "plan-gate" }
  | { phase: "red"; child?: TaskId<RedCapture> }
  | { phase: "spec-gate" }
  | { phase: "green"; child?: TaskId<GreenSession> }
  | { phase: "prove"; child?: TaskId<ProveResult> }
  | { phase: "promote-gate" }
  | { phase: "promote"; child?: TaskId<PromoteResult> }
  /**
   * `round` scopes the two exit keys; `from` is the phase (or gate) the park came from, recorded with the sleep so
   * the wake routes without guessing. Absent `from` is a park stored before routing existed; it re-opens the spec
   * gate, the one gate a human can legitimately decide to revisit.
   */
  | { phase: "needs-human"; round: number; from?: JobPhaseName };

/** What a finished job settles with; the JobDoc carries the same verdict as its receipt. */
export type JobResult = {
  planId: string;
  outcome: JobOutcome;
};

/** Read the value a waking gate was signalled with; a wake without one is a broken invariant, not a state. */
function signalled<T>(state: { kind: "value"; value: T } | { kind: "expired" } | undefined, where: string): T {
  if (state?.kind !== "value") throw new Error(`${where} woke without a signal value`);
  return state.value;
}

export const JobTask = defineTask<JobInput, JobCheckpoint, JobResult>({
  name: "espec.job",
  version: 2,
  initial: () => ({ phase: "plan-gate" }),
  phases: {
    /** Gate 0: nothing runs until `start` signals the plan key. */
    "plan-gate": async (task, runtime, context) => {
      const planId = task.input.planId;
      const key = planSignalKey(planId);
      if (task.state.wake?.reason !== "signal") {
        await runtime.commit(async (tx) => {
          const job = await tx.doc(JobDoc, planId, { planId });
          job.phase = "plan-gate";
          return { status: "sleeping", checkpoint: { phase: "plan-gate" }, signals: [StartRequest.key(key)] };
        }, context);
        return;
      }
      const start = signalled(await runtime.readSignal(StartRequest, key, context), `espec.job ${task.id} plan-gate`);
      await runtime.commit(async (tx) => {
        const job = await tx.doc(JobDoc, planId, { planId });
        job.phase = "red";
        job.gates.start = { key, by: start.by, at: start.at };
        return { status: "running", checkpoint: { phase: "red" } };
      }, context);
    },

    /** Spawn the RED child, join its capture outcome, then open the spec gate. */
    red: async (task, runtime, context) => {
      const planId = task.input.planId;
      const child = task.state.checkpoint.child;
      if (child === undefined) {
        await spawnPhase<RedCapture>(runtime, context, planId, {
          phase: "red",
          run: "red",
          checkpoint: (red) => ({ phase: "red", child: red }),
          create: (tx, facts) => {
            const feedback = routedFeedback(facts.job, "red");
            return tx.createTask(
              RedTask,
              {
                ...phaseFacts(task.input),
                startAttempt: facts.attempt,
                ...(facts.forkOf === undefined ? {} : { forkOf: facts.forkOf }),
                ...(feedback === undefined ? {} : { feedback }),
              },
              { ownership: { kind: "task", taskId: task.id } },
            );
          },
        });
        return;
      }
      const capture = await joinOrPark(runtime, context, planId, "red", child);
      if (capture === undefined) return;
      // The phase hands its conversation and requestId up in the outcome; the supervisor is the sole JobDoc writer.
      await advancePhase(runtime, context, planId, {
        next: "spec-gate",
        checkpoint: { phase: "spec-gate" },
        close: { run: "red", receipt: capture },
      });
    },

    /**
     * Gate 1: a human approves or rejects the RED evidence; approval freezes the plan into the JobDoc. Each entry
     * of the gate sleeps on its own key: the first keeps the plan key, a human re-opening their own gate gets the
     * next entry-scoped key, derived from the receipt the last decision wrote.
     */
    "spec-gate": async (task, runtime, context) => {
      const planId = task.input.planId;
      if (task.state.wake?.reason !== "signal") {
        await runtime.commit(async (tx) => {
          const job = await tx.doc(JobDoc, planId, { planId });
          const entry = nextEntry(job.gates.specApproval);
          job.phase = "spec-gate";
          return {
            status: "sleeping",
            checkpoint: { phase: "spec-gate" },
            signals: [SpecApproval.key(gateEntryKey(planId, entry))],
          };
        }, context);
        return;
      }
      // The receipt the last decision wrote is the entry's only source, so the sleep and this read derive one key.
      const job = await runtime.snapshot(JobDoc, planId, context);
      const entry = nextEntry(job?.gates.specApproval);
      const key = gateEntryKey(planId, entry);
      const approval = signalled(
        await runtime.readSignal(SpecApproval, key, context),
        `espec.job ${task.id} spec-gate`,
      );
      const at = runtime.now();
      const approvalReceipt = {
        key,
        entry,
        approved: approval.approved,
        ...(approval.note === undefined ? {} : { note: approval.note }),
        at,
      };
      if (!approval.approved) {
        await parkForHuman(runtime, planId, "spec-gate", context, (current) => {
          current.gates.specApproval = approvalReceipt;
        });
        return;
      }
      // The receipt is the running job's only plan source, so the read happens inside the freezing commit: the
      // commit that stores `approvedPlan` is the commit whose plan it read, and a concurrent `amendPlan` is either
      // before it (frozen) or after it (unreachable from this job) — never interleaved between read and freeze.
      await runtime.commit(async (tx) => {
        const plan = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
        if (isUncommittedPlan(plan)) throw new Error(`espec.job ${task.id}: plan ${planId} is missing`);
        const job = await tx.doc(JobDoc, planId, { planId });
        job.phase = "green";
        job.gates.specApproval = approvalReceipt;
        job.approvedPlan = { plan: plan.plan, key, at };
        return { status: "running", checkpoint: { phase: "green" } };
      }, context);
    },

    /** Spawn the GREEN child, join its session, then advance to PROVE. */
    green: async (task, runtime, context) => {
      const planId = task.input.planId;
      const child = task.state.checkpoint.child;
      if (child === undefined) {
        await spawnPhase<GreenSession>(runtime, context, planId, {
          phase: "green",
          run: "green",
          checkpoint: (green) => ({ phase: "green", child: green }),
          create: (tx, facts) => {
            const feedback = routedFeedback(facts.job, "green");
            return tx.createTask(
              GreenTask,
              {
                ...phaseFacts(task.input),
                startAttempt: facts.attempt,
                ...(facts.forkOf === undefined ? {} : { forkOf: facts.forkOf }),
                ...(feedback === undefined ? {} : { feedback }),
              },
              { ownership: { kind: "task", taskId: task.id } },
            );
          },
        });
        return;
      }
      const session = await joinOrPark(runtime, context, planId, "green", child);
      if (session === undefined) return;
      await advancePhase(runtime, context, planId, {
        next: "prove",
        checkpoint: { phase: "prove" },
        close: { run: "green", receipt: session },
      });
    },

    /** Spawn PROVE (which writes ProofDoc), then advance on its verdict or park a human with the proof referenced. */
    prove: async (task, runtime, context) => {
      const planId = task.input.planId;
      const child = task.state.checkpoint.child;
      if (child === undefined) {
        const job = await runtime.snapshot(JobDoc, planId, context);
        const conversationId = job === undefined ? undefined : latestConversation(job, "green");
        if (conversationId === undefined) {
          // Without GREEN's conversation there is no worktree to verify, so no proof can be honest.
          await parkForHuman(runtime, planId, "prove", context);
          return;
        }
        await spawnPhase<ProveResult>(runtime, context, planId, {
          phase: "prove",
          run: "prove",
          checkpoint: (prove) => ({ phase: "prove", child: prove }),
          create: (tx, facts) =>
            tx.createTask(
              ProveTask,
              {
                ...phaseFacts(task.input),
                attempt: facts.attempt,
                conversationId,
                ...(task.input.prove === undefined ? {} : { suite: task.input.prove }),
              },
              { ownership: { kind: "task", taskId: task.id } },
            ),
        });
        return;
      }
      const proof = await joinOrPark(runtime, context, planId, "prove", child);
      if (proof === undefined) return;
      const at = runtime.now();
      const receipt = {
        verdict: proof.verdict,
        attempt: proof.attempt,
        checks: proof.checks,
        doc: ProofDoc.definition.kind,
        at,
      };
      if (proof.verdict !== "passed") {
        // The proof is the fact a human is handed: it is referenced in the receipt, never recomputed (D6).
        await parkForHuman(runtime, planId, "prove", context, (job) => {
          job.proof = receipt;
        });
        return;
      }
      await advancePhase(runtime, context, planId, {
        next: "promote-gate",
        checkpoint: { phase: "promote-gate" },
        close: { run: "prove" },
        receipt: (job) => {
          job.proof = receipt;
        },
      });
    },

    /** Gate 2: a human authorises the one external effect a job performs. Its entries scope keys like the spec gate. */
    "promote-gate": async (task, runtime, context) => {
      const planId = task.input.planId;
      if (task.state.wake?.reason !== "signal") {
        await runtime.commit(async (tx) => {
          const job = await tx.doc(JobDoc, planId, { planId });
          const entry = nextEntry(job.gates.promote);
          job.phase = "promote-gate";
          return {
            status: "sleeping",
            checkpoint: { phase: "promote-gate" },
            signals: [PromoteRequest.key(gateEntryKey(planId, entry))],
          };
        }, context);
        return;
      }
      const job = await runtime.snapshot(JobDoc, planId, context);
      const entry = nextEntry(job?.gates.promote);
      const key = gateEntryKey(planId, entry);
      const request = signalled(
        await runtime.readSignal(PromoteRequest, key, context),
        `espec.job ${task.id} promote-gate`,
      );
      const receipt: GateReceipt = { key, entry, by: request.by, at: runtime.now() };
      await runtime.commit(async (tx) => {
        const job = await tx.doc(JobDoc, planId, { planId });
        job.phase = "promote";
        job.gates.promote = receipt;
        return { status: "running", checkpoint: { phase: "promote" } };
      }, context);
    },

    /** Spawn the git effect's task in GREEN's conversation, join it, and settle the job with its receipt. */
    promote: async (task, runtime, context) => {
      const planId = task.input.planId;
      const child = task.state.checkpoint.child;
      if (child === undefined) {
        const job = await runtime.snapshot(JobDoc, planId, context);
        const conversationId = job === undefined ? undefined : latestConversation(job, "green");
        const workspace = task.input.workspace;
        if (conversationId === undefined || workspace === undefined) {
          // The effect needs the worktree and the conversation that resolves it; without both a human decides.
          await parkForHuman(runtime, planId, "promote", context);
          return;
        }
        await spawnPhase<PromoteResult>(runtime, context, planId, {
          phase: "promote",
          checkpoint: (promote) => ({ phase: "promote", child: promote }),
          // Conversation-owned in GREEN's conversation: runtime.env() there resolves the worktree the plan used.
          create: (tx) =>
            tx.createTask(
              PromoteTask,
              { planId, workspace },
              { ownership: { kind: "conversation" }, conversationId },
            ),
        });
        return;
      }
      const receipt = await joinOrPark(runtime, context, planId, "promote", child);
      if (receipt === undefined) return;
      await runtime.commit(async (tx) => {
        const job = await tx.doc(JobDoc, planId, { planId });
        job.phase = "terminal";
        job.outcome = "proved";
        job.promotion = {
          commit: receipt.commit,
          branch: receipt.branch,
          target: receipt.target,
          alreadyDone: receipt.alreadyDone,
        };
        return {
          status: "terminal",
          outcome: { status: "completed", result: { planId, outcome: "proved" } },
        };
      }, context);
    },

    /** The park's router; the routing lives in `needs-human.ts` with the keys and the sleep it answers. */
    "needs-human": async (task, runtime, context) => {
      await routeParkedJob(task, runtime, context);
    },
  },
  /** Abort settles the job visibly and records the outcome in the same commit. */
  abort: async (task, runtime, context) => {
    const planId = task.input.planId;
    await runtime.commit(async (tx) => {
      const job = await tx.doc(JobDoc, planId, { planId });
      job.phase = "terminal";
      job.outcome = "aborted";
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context);
  },
  /**
   * Version 2 routes park wakes. The phase variants are unchanged; a parked `needs-human` checkpoint is normalized
   * to carry a valid round and, when one was recorded, its `from`. A version-1 park has no `from`, which is exactly
   * what the routing handler treats as "re-open the spec gate", so an old park resumes instead of dead-keying.
   */
  migrate: (input, checkpoint) => ({
    input: input as unknown as JobInput,
    checkpoint: normalizeNeedsHumanCheckpoint(checkpoint),
  }),
});
