/**
 * The controller verb set: admission and every human gate, each a durable commit (the abort pair is the one
 * documented exception below).
 *
 * Why: no model mediates a workflow verb. A plan is admitted once as validated data, and every later decision
 * is a typed signal delivered on a key derived from the planId, with a data-only `GateDecision` entry for the
 * audit trail. The plan document doubles as the signal index (`planId → jobTaskId`), so a client needs nothing
 * but a verb and a planId (AGENTS.md ownership rules 1 and 7, decision D3).
 *
 * Commands serialize through a promise queue, so two clients cannot interleave a commit's reads and writes;
 * aborts jump that queue, wait for the in-flight command to settle, and then wait for the job's own tree to
 * reach its terminal receipt (decision D5). Inside a gate commit the signal write precedes the entry write:
 * `tx.signal()` reads the task, and a table write before it would make that read illegal (`ReadAfterWrite`) —
 * the ordering `tests/workflow-loop.test.ts` established.
 *
 * Every gate verb validates the parked phase before delivering: `start`/`approve`/`promote`/`retry`/`intervene` read
 * JobDoc with `harness.snapshot()` *outside* the commit, because `tx.doc()` on a family member materializes an absent
 * one from its seed and composition is not a JobDoc writer (rule 2). A signal to a non-sleeping task is stored by
 * the engine and latched for a later wake, so an early `approve` would otherwise authorise the spec gate without a
 * human ever seeing RED's evidence. A wrong phase is a typed `WrongGateError` and writes nothing; a duplicate signal
 * to the gate that is actually parked stays the engine's idempotent duplicate. The park exits read the current round
 * from the same snapshot, and `approve`/`promote` derive their key from the same last gate receipt the sleeping gate
 * read, so verb and task cannot disagree about which round or gate entry is being addressed.
 *
 * `abortJob`/`cancelPlan` are the engine-forced exception to "entry plus signal in one commit": pi-durable has
 * no `tx.abortTask`, so the verb records its intent entry and then performs `harness.abortTask()`, which is
 * itself an atomic commit of the abort mark and its cascade (rule 8: intent → effect → outcome). The abort's
 * outcome is the terminal JobTask receipt.
 *
 * Depends on: pi-durable's Harness/Conversation transaction surface, pi-schema for plan validation, the state
 * barrel's vocabulary, and the workflow barrel's `JobTask`. Consumers: `main.ts`, tests, and future clients.
 */
import type {
  Conversation,
  Harness,
  SignalResult,
  SignalToken,
  TaskId,
  Tx,
} from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import {
  ABSENT_PLAN_SEED,
  GateDecision,
  HumanIntervention,
  JobDoc,
  PlanDoc,
  PlanEvent,
  PlanSeed,
  PromoteRequest,
  RetryRequest,
  SpecApproval,
  StartRequest,
  isUncommittedPlan,
  planSignalKey,
  type GateVerb,
  type JobDocValue,
  type JobPhase,
  type PlanContent,
  type RetryScope,
  type SignalPayload,
} from "../state/index.ts";
import { JobTask, gateEntryKey, humanKey, parkedRound, retryKey, type JobInput } from "../workflow/index.ts";

/** The Harness context parameter, named once so this module imports no Chord type. */
type RunContext = Parameters<Harness["root"]>[0];

/** A plan was rejected before admission; nothing was written. */
export class PlanValidationError extends Error {
  readonly planId: string;
  readonly errors: readonly { readonly path: string; readonly message: string }[];

  constructor(planId: string, errors: readonly { readonly path: string; readonly message: string }[]) {
    super(`Plan ${planId} is invalid: ${errors.map((error) => `${error.path || "/"} ${error.message}`).join("; ")}`);
    this.name = "PlanValidationError";
    this.planId = planId;
    this.errors = errors;
  }
}

/** A verb named a planId no `commitPlan` has admitted. */
export class UnknownPlanError extends Error {
  readonly planId: string;

  constructor(planId: string) {
    super(`Plan ${planId} is not committed`);
    this.name = "UnknownPlanError";
    this.planId = planId;
  }
}

/** Admission refuses to overwrite an existing plan lifecycle; the contract is one planId, one job. */
export class PlanAlreadyCommittedError extends Error {
  readonly planId: string;

  constructor(planId: string) {
    super(`Plan ${planId} is already committed; use amendPlan for a changed plan`);
    this.name = "PlanAlreadyCommittedError";
    this.planId = planId;
  }
}

/** The gates whose phase a verb validates before it delivers; an abort or a plan edit has no gate. */
export type GatePhaseExpectation = "plan-gate" | "spec-gate" | "promote-gate" | "needs-human";

/** A gate verb addressed a job that is not parked at that gate; nothing was delivered or journaled. */
export class WrongGateError extends Error {
  readonly planId: string;
  readonly verb: GateVerb;
  readonly expected: GatePhaseExpectation;
  readonly actual: JobPhase;

  constructor(verb: GateVerb, planId: string, expected: GatePhaseExpectation, actual: JobPhase) {
    super(`Cannot ${verb} plan ${planId}: the job is parked at ${actual}, not ${expected}`);
    this.name = "WrongGateError";
    this.planId = planId;
    this.verb = verb;
    this.expected = expected;
    this.actual = actual;
  }
}

/** The fixed verb set; every method is one atomic commit except the engine-forced abort pair. */
export type Controller = {
  /** Validate and admit a plan, creating its supervisor parked in `plan-gate`. Returns the job task id. */
  commitPlan(planId: string, plan: PlanContent): Promise<TaskId>;
  /** Rewrite the committed plan; a running job is immune because its approval froze the old content. */
  amendPlan(planId: string, plan: PlanContent): Promise<void>;
  start(planId: string, request?: Partial<{ by: string; at: number }>): Promise<SignalResult>;
  approve(planId: string, decision: { approved: boolean; note?: string }): Promise<SignalResult>;
  promote(planId: string, request?: Partial<{ by: string }>): Promise<SignalResult>;
  /** Re-run a phase of the parked job, recorded on the park's next attempt key. */
  retry(planId: string, scope: RetryScope): Promise<SignalResult>;
  /** Answer a `needs-human` park with a human instruction, on the key that park is listening on. */
  intervene(planId: string, instruction: string): Promise<SignalResult>;
  /** Abort a running job; cascades to its phase task and conversations, then waits for its terminal receipt. */
  abortJob(planId: string): Promise<void>;
  /** Abort a plan still parked in `plan-gate` (the same engine commit as abortJob). */
  cancelPlan(planId: string): Promise<void>;
};

export type ControllerOptions = {
  readonly harness: Harness;
  /** The conversation every verb commits on: the reserved root. */
  readonly root: Conversation;
  readonly context: RunContext;
  /**
   * Clock for entry and payload stamps; injectable for deterministic tests. The composition root passes the same
   * clock to the Harness, so a controller stamp and a `TaskRuntime.now()` receipt share one time domain.
   */
  readonly now?: () => number;
  /** Install a plan's context extension before its JobTask can run (the registry lives outside this file). */
  readonly installPlan?: (planId: string) => void;
};

/** The validated plan schema, compiled once: admission is mechanical, not a prose review. */
const planValidator = compile(PlanSeed);

/** Validate plan content, returning it unchanged when valid. Throws before any commit is opened. */
function validated(planId: string, plan: PlanContent): PlanContent {
  const result = planValidator.validate(plan);
  if (!result.ok) throw new PlanValidationError(planId, result.errors);
  return result.value;
}

/** The supervisor task of a committed plan, read inside a commit. */
async function jobTaskOf(tx: Tx, planId: string): Promise<TaskId> {
  const record = await tx.doc(PlanDoc, planId, ABSENT_PLAN_SEED);
  if (isUncommittedPlan(record)) throw new UnknownPlanError(planId);
  return record.jobTaskId;
}

/** The input a JobTask is admitted with: the planId plus the plan-derived facts its phases need. */
function jobInput(planId: string, plan: PlanContent): JobInput {
  return {
    planId,
    ...(plan.capture === undefined ? {} : { capture: plan.capture }),
    ...(plan.prove === undefined ? {} : { prove: plan.prove }),
    ...(plan.workspace === undefined ? {} : { workspace: { kind: "worktree", path: plan.workspace } }),
  };
}

/** The JobDoc seed's phase: an absent member is a job that has not committed its first receipt yet. */
const INITIAL_PHASE: JobPhase = "plan-gate";

/** Build the controller over one open machine. */
export function createController(options: ControllerOptions): Controller {
  const { harness, root, context } = options;
  const clock = options.now ?? Date.now;

  // Command queue: one operation runs at a time, in invocation order. `jumps` holds abort/cancel ahead of it.
  const queued: Array<() => void> = [];
  let running: Promise<unknown> | undefined;
  let jumps = 0;

  function drain(): void {
    if (jumps > 0 || running !== undefined) return;
    const start = queued.shift();
    start?.();
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queued.push(() => {
        const attempt = operation();
        const settled = attempt.then(
          (value) => {
            running = undefined;
            drain();
            return value;
          },
          (error: unknown) => {
            running = undefined;
            drain();
            throw error;
          },
        );
        running = settled;
        settled.then(resolve, reject);
      });
      drain();
    });
  }

  /**
   * The supervisor's committed phase and parked round, read with a non-materializing snapshot. `tx.doc()` would
   * create an absent JobDoc member from its seed, and composition is not a JobDoc writer (rule 2); the value read
   * here is the receipt the supervisor committed for the gate the delivered signal addresses. An absent member is
   * the seed's phase (`plan-gate`) with the first park's round.
   */
  async function jobStateOf(
    planId: string,
  ): Promise<{ phase: JobPhase; job: JobDocValue | undefined; round: number }> {
    const job = await harness.snapshot(JobDoc, planId, context);
    return {
      phase: job?.phase ?? INITIAL_PHASE,
      job,
      round: job === undefined ? 0 : parkedRound(job),
    };
  }

  /**
   * Refuse a verb whose gate is not the phase the job is parked at, before any write is staged. The returned
   * snapshot is the committed JobDoc the verb derives its delivery key from.
   */
  async function requirePhase(
    verb: GateVerb,
    planId: string,
    expected: GatePhaseExpectation,
  ): Promise<{ job: JobDocValue | undefined; round: number }> {
    const state = await jobStateOf(planId);
    if (state.phase !== expected) throw new WrongGateError(verb, planId, expected, state.phase);
    return { job: state.job, round: state.round };
  }

  let jumpTail: Promise<void> = Promise.resolve();

  /** Run `operation` ahead of queued commands, after the one already running settles. */
  function jump<T>(operation: () => Promise<T>): Promise<T> {
    const previous = jumpTail;
    let finish!: () => void;
    jumpTail = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return previous.then(async () => {
      jumps += 1;
      try {
        while (running !== undefined) {
          await running.catch(() => undefined);
        }
        return await operation();
      } finally {
        jumps -= 1;
        if (jumps === 0) drain();
        finish();
      }
    });
  }

  /**
   * One gate verb's commit: resolve the supervisor through PlanDoc, deliver the typed signal, then append the
   * evidence entry. The signal write MUST precede the entry (see the file comment).
   */
  function gate<T extends SignalPayload>(
    verb: GateVerb,
    planId: string,
    expected: GatePhaseExpectation,
    token: SignalToken<T>,
    keyOf: (job: JobDocValue | undefined) => string,
    value: T,
  ): Promise<SignalResult> {
    return enqueue(async () => {
      const { job } = await requirePhase(verb, planId, expected);
      const key = keyOf(job);
      return root.commit(async (tx) => {
        const jobTaskId = await jobTaskOf(tx, planId);
        const delivered = await tx.signal(jobTaskId, token, key, value);
        await tx.appendEntry(GateDecision, root.id, { data: { planId, verb, key, payload: value } });
        return delivered;
      }, context);
    });
  }

  /** Abort a job's whole ownership tree. The intent entry precedes the engine's own abort commit. */
  function stop(verb: "abort" | "cancel", planId: string): Promise<void> {
    return jump(async () => {
      const plan = await harness.snapshot(PlanDoc, planId, context);
      if (plan === undefined || isUncommittedPlan(plan)) throw new UnknownPlanError(planId);
      await root.commit(async (tx) => {
        await tx.appendEntry(GateDecision, root.id, {
          data: { planId, verb, key: planSignalKey(planId), payload: null },
        });
      }, context);
      await harness.abortTask(plan.jobTaskId, context);
      // Wait for this job, not root-wide idle: other plans may be parked forever, and a parked task is not idle.
      await harness.waitForTask(plan.jobTaskId, context);
    });
  }

  return {
    async commitPlan(planId: string, plan: PlanContent): Promise<TaskId> {
      const content = validated(planId, plan);
      options.installPlan?.(planId);
      return enqueue(() =>
        root.commit(async (tx) => {
          const record = await tx.doc(PlanDoc, planId, content);
          if (!isUncommittedPlan(record)) throw new PlanAlreadyCommittedError(planId);
          const at = clock();
          const jobTaskId = await tx.createTask(JobTask, jobInput(planId, content), {
            ownership: { kind: "conversation" },
            conversationId: root.id,
          });
          record.plan = content;
          record.jobTaskId = jobTaskId;
          record.createdAt = at;
          record.amendedAt = at;
          await tx.appendEntry(PlanEvent, root.id, { data: { planId, event: "committed", at } });
          return jobTaskId;
        }, context),
      );
    },

    async amendPlan(planId: string, plan: PlanContent): Promise<void> {
      const content = validated(planId, plan);
      await enqueue(() =>
        root.commit(async (tx) => {
          const record = await tx.doc(PlanDoc, planId, content);
          if (isUncommittedPlan(record)) throw new UnknownPlanError(planId);
          const at = clock();
          record.plan = content;
          record.amendedAt = at;
          await tx.appendEntry(PlanEvent, root.id, { data: { planId, event: "amended", at } });
        }, context),
      );
    },

    start(planId: string, request?: Partial<{ by: string; at: number }>): Promise<SignalResult> {
      const value = { by: request?.by ?? "human", at: request?.at ?? clock() };
      return gate("start", planId, "plan-gate", StartRequest, () => planSignalKey(planId), value);
    },

    approve(planId: string, decision: { approved: boolean; note?: string }): Promise<SignalResult> {
      const value = {
        approved: decision.approved,
        ...(decision.note === undefined ? {} : { note: decision.note }),
      };
      // The sleeping spec gate derived its entry from this same receipt: first entry = plan key, a re-opened gate =
      // the next entry-scoped key.
      return gate(
        "approve",
        planId,
        "spec-gate",
        SpecApproval,
        (job) => gateEntryKey(planId, (job?.gates.specApproval?.entry ?? 0) + 1),
        value,
      );
    },

    promote(planId: string, request?: Partial<{ by: string }>): Promise<SignalResult> {
      return gate(
        "promote",
        planId,
        "promote-gate",
        PromoteRequest,
        (job) => gateEntryKey(planId, (job?.gates.promote?.entry ?? 0) + 1),
        { by: request?.by ?? "human" },
      );
    },

    retry(planId: string, scope: RetryScope): Promise<SignalResult> {
      return enqueue(async () => {
        const { round } = await requirePhase("retry", planId, "needs-human");
        return root.commit(async (tx) => {
          const jobTaskId = await jobTaskOf(tx, planId);
          const key = retryKey(planId, round);
          const value = { scope };
          const delivered = await tx.signal(jobTaskId, RetryRequest, key, value);
          await tx.appendEntry(GateDecision, root.id, { data: { planId, verb: "retry", key, payload: value } });
          return delivered;
        }, context);
      });
    },

    intervene(planId: string, instruction: string): Promise<SignalResult> {
      return enqueue(async () => {
        const { round } = await requirePhase("intervene", planId, "needs-human");
        return root.commit(async (tx) => {
          const jobTaskId = await jobTaskOf(tx, planId);
          const key = humanKey(planId, round);
          const value = { instruction };
          const delivered = await tx.signal(jobTaskId, HumanIntervention, key, value);
          await tx.appendEntry(GateDecision, root.id, {
            data: { planId, verb: "intervene", key, payload: value },
          });
          return delivered;
        }, context);
      });
    },

    abortJob(planId: string): Promise<void> {
      return stop("abort", planId);
    },

    cancelPlan(planId: string): Promise<void> {
      return stop("cancel", planId);
    },
  };
}
