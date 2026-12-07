/**
 * PromoteTask — the PROMOTE phase child: the job's one external effect, and its memo-keyed idempotency.
 *
 * Why: promotion is the only effect that leaves the job's own workspace, so it is isolated in its own task where the
 * intent → effect → outcome sandwich keeps git outside every commit that records it (rule 8). The task lives in the
 * GREEN phase conversation, which is what makes `runtime.env()` resolve the worktree the plan was implemented in; the
 * *target* checkout is discovered from that worktree rather than assumed, so one git repository — however many
 * worktrees it has — is all the task needs.
 *
 * The effect is: commit the worktree's work (a no-op when nothing is staged, so replaying it is harmless), then
 * fast-forward the target checkout to that commit. Both steps read git state before writing it, which makes the
 * pair safe to ask again; the memo makes it safe to *not* ask twice:
 *
 *   1. `espec.promote.receipt` present  → the effect completed; settle with the stored receipt, no git at all.
 *   2. `espec.promote.effect` present   → an earlier invocation reached the effect. Inspect first, with reads only:
 *                                          the worktree tip and `merge-base --is-ancestor` against the target.
 *                                          If the effect landed (the tip is an ancestor and is no longer the
 *                                          pre-effect tip), settle `alreadyDone` with no `add -A`, no `commit`, no
 *                                          `merge` — post-crash edits in the worktree stay untracked, never swept
 *                                          into a promotion that already happened.
 *                                          If it did not land (the tip is still the pre-effect tip, or it is not an
 *                                          ancestor), run the full apply; the memo is already present and
 *                                          first-write-wins keeps it.
 *   3. otherwise                        → discover the effect's key (worktree, main checkout, branch, target, and
 *                                          the pre-effect worktree tip), store it with a first-write-wins memo, and
 *                                          only then run git.
 *
 * Because the memo is written *before* the first effect command, a crash between the merge and the outcome commit
 * cannot re-run the merge on resume: the resumed invocation takes path 2 and verifies instead. The pre-effect tip
 * in the key is what distinguishes a commit step that already ran from a crash that preceded the first command — an
 * ancestor check alone would mistake a not-yet-committed worktree (whose HEAD is the branch point) for a landed
 * merge. This task is not a tool, so there is no `replay` flag and no safe default to lean on; the memo is the
 * idempotency.
 *
 * Depends on: pi-durable's task DSL and the state barrel's SandboxRef/PromoteReceipt vocabulary. Consumers: the
 * JobTask's `promote` phase spawns it and joins `PromoteResult`.
 */
import { defineTask, type JsonObject, type TaskRuntime } from "@earendil-works/pi-durable";
import type { PromoteReceipt, SandboxRef } from "../state/index.ts";

export type PromoteInput = {
  planId: string;
  /** The workspace the work was done in: a worktree whose branch is promoted into its repository's checkout. */
  workspace: SandboxRef;
};

/** One phase: the whole effect and its receipt, entered again from the memo after a crash. */
export type PromoteCheckpoint = { phase: "promote" };

/** The promotion receipt the supervisor joins: what the one external effect actually did. */
export type PromoteResult = PromoteReceipt & { planId: string };

/** The phase runtime, named once so the git helpers can take it. */
type PromoteRuntime = TaskRuntime<PromoteInput, PromoteCheckpoint, PromoteResult, object>;

/** The environment a worktree conversation resolves: the only host this effect may touch. */
type WorkspaceEnv = NonNullable<Awaited<ReturnType<PromoteRuntime["env"]>>>;

/** The invocation context, derived from the not-re-exported `Context` type pi-durable passes through. */
type PromoteContext = Parameters<PromoteRuntime["commit"]>[1];

/** The memo names: the effect key, and the receipt the effect produced. Absent means "not yet". */
const EFFECT_MEMO = "espec.promote.effect";
const RECEIPT_MEMO = "espec.promote.receipt";

/**
 * The effect's key, as stored before the first git command runs: what is being promoted, from where, into what.
 * It is the memo's value for `EFFECT_MEMO`, so a resumed invocation verifies against what the crashed one intended
 * rather than re-deriving it from a workspace that may have changed.
 */
type EffectKey = {
  worktree: string;
  /** The main checkout's root path, where the merge runs. */
  checkout: string;
  /** The worktree's branch, as `git rev-parse --abbrev-ref` names it. */
  branch: string;
  /** The branch the target checkout has checked out, normally `main`. */
  targetBranch: string;
  /**
   * The worktree tip when the key was stored, before any effect command. A resume whose tip is still this one never
   * ran the commit step. Absent on keys written by earlier versions, whose resumes fall back to the ancestor check.
   */
  base?: string;
};

/** One git invocation's result, or why it could not run: git ran by argument array, never through a shell. */
type GitRun = { ok: true; exitCode: number; output: string } | { ok: false; message: string };

/** The checkout a worktree's common git directory belongs to: the path before the final separator. */
function checkoutOf(commonDir: string): string {
  const trimmed = commonDir.replace(/[/\\]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return cut > 0 ? trimmed.slice(0, cut) : trimmed;
}

/** Run one git command in the workspace environment and collect its output, bounded. */
async function git(
  env: WorkspaceEnv,
  args: readonly string[],
  context: PromoteContext,
): Promise<GitRun> {
  let output = "";
  const executed = await env.exec(
    ["git", ...args],
    {
      spill: { afterBytes: 65_536, afterLines: 512 },
      onOutput: (text: string) => {
        if (output.length < 8_192) output += text;
      },
    },
    context,
  );
  return executed.ok
    ? { ok: true, exitCode: executed.value.exitCode, output: output.trim() }
    : { ok: false, message: `git ${args.join(" ")} could not run: ${executed.error.message}` };
}

/** A command that must succeed; anything else is a typed failure the task reports instead of the effect. */
type GitStep = { ok: true; output: string } | { ok: false; message: string };

/** Run a git command that must exit zero. */
async function required(
  env: WorkspaceEnv,
  args: readonly string[],
  context: PromoteContext,
): Promise<GitStep> {
  const run = await git(env, args, context);
  if (!run.ok) return run;
  if (run.exitCode !== 0) {
    return {
      ok: false,
      message: `git ${args.join(" ")} failed with exit code ${run.exitCode}: ${run.output}`,
    };
  }
  return { ok: true, output: run.output };
}

/**
 * Discover the effect's key from the worktree: its branch and its repository's git directory in one `rev-parse`,
 * then the branch the target checkout holds. Two invocations, and no assumption about where the main checkout is.
 */
async function discover(
  env: WorkspaceEnv,
  worktree: string,
  context: PromoteContext,
): Promise<{ ok: true; key: EffectKey } | { ok: false; message: string }> {
  const located = await required(
    env,
    ["-C", worktree, "rev-parse", "--abbrev-ref", "HEAD", "--path-format=absolute", "--git-common-dir"],
    context,
  );
  if (!located.ok) return located;
  const [branch, commonDir] = located.output.split("\n");
  if (branch === undefined || commonDir === undefined || branch === "" || commonDir === "") {
    return { ok: false, message: `PROMOTE could not locate the worktree's branch and git directory: ${located.output}` };
  }
  const checkout = checkoutOf(commonDir);
  const target = await required(env, ["-C", checkout, "rev-parse", "--abbrev-ref", "HEAD"], context);
  if (!target.ok) return target;
  const base = await required(env, ["-C", worktree, "rev-parse", "HEAD"], context);
  if (!base.ok) return base;
  return {
    ok: true,
    key: { worktree, checkout, branch, targetBranch: target.output, base: base.output },
  };
}

/**
 * Read-only observation of the effect's progress: the worktree tip, and whether the target already contains it.
 * Nothing here mutates, which is what lets a resume decide before running any effect command.
 */
async function inspect(
  env: WorkspaceEnv,
  key: EffectKey,
  context: PromoteContext,
): Promise<{ ok: true; tip: string; landed: boolean } | { ok: false; message: string }> {
  const tip = await required(env, ["-C", key.worktree, "rev-parse", "HEAD"], context);
  if (!tip.ok) return tip;
  const ancestor = await git(env, ["-C", key.checkout, "merge-base", "--is-ancestor", tip.output, "HEAD"], context);
  if (!ancestor.ok) return ancestor;
  if (ancestor.exitCode > 1) {
    return {
      ok: false,
      message: `git merge-base --is-ancestor failed with exit code ${ancestor.exitCode}: ${ancestor.output}`,
    };
  }
  return { ok: true, tip: tip.output, landed: ancestor.exitCode === 0 };
}

/** The receipt of a target checkout's current tip, as one read; the effect's outcome never invents a commit. */
async function receiptAt(
  env: WorkspaceEnv,
  key: EffectKey,
  alreadyDone: boolean,
  context: PromoteContext,
): Promise<{ ok: true; receipt: PromoteReceipt } | { ok: false; message: string }> {
  const head = await required(env, ["-C", key.checkout, "rev-parse", "HEAD"], context);
  if (!head.ok) return head;
  return {
    ok: true,
    receipt: { commit: head.output, branch: key.branch, target: key.targetBranch, alreadyDone },
  };
}

/**
 * The effect itself: record the worktree's work as a commit (nothing staged means nothing to record, which is what
 * makes this step replayable), then fast-forward the target checkout to that commit unless it already contains it.
 */
async function apply(
  env: WorkspaceEnv,
  key: EffectKey,
  planId: string,
  context: PromoteContext,
): Promise<{ ok: true; receipt: PromoteReceipt } | { ok: false; message: string }> {
  const staged = await required(env, ["-C", key.worktree, "add", "-A"], context);
  if (!staged.ok) return staged;
  const pending = await git(env, ["-C", key.worktree, "diff", "--cached", "--quiet"], context);
  if (!pending.ok) return pending;
  if (pending.exitCode !== 0) {
    // Exit code 1 is "there are staged changes"; anything higher is a git failure.
    if (pending.exitCode > 1) {
      return { ok: false, message: `git diff --cached failed with exit code ${pending.exitCode}` };
    }
    const committed = await required(env, ["-C", key.worktree, "commit", "-m", `espec: promote ${planId}`], context);
    if (!committed.ok) return committed;
  }

  // Ask before merging: after a first attempt this read is what proves whether the merge is still owed, and on the
  // first run it is the same question asked once, so the two paths cannot disagree.
  const observed = await inspect(env, key, context);
  if (!observed.ok) return observed;
  if (!observed.landed) {
    const merged = await required(env, ["-C", key.checkout, "merge", "--ff-only", observed.tip], context);
    if (!merged.ok) return merged;
  }
  const receipt = await receiptAt(env, key, observed.landed, context);
  return receipt;
}

/** The terminal commit every exit of this task takes, with its typed outcome. */
async function settle(
  runtime: PromoteRuntime,
  planId: string,
  outcome: { ok: true; result: PromoteResult } | { ok: false; message: string; detail: JsonObject },
  context: PromoteContext,
): Promise<void> {
  await runtime.commit(
    () => ({
      status: "terminal",
      outcome: outcome.ok
        ? { status: "completed", result: outcome.result }
        : { status: "failed", error: { message: outcome.message, detail: outcome.detail } },
    }),
    context,
  );
}

export const PromoteTask = defineTask<PromoteInput, PromoteCheckpoint, PromoteResult>({
  name: "espec.promote",
  version: 1,
  initial: () => ({ phase: "promote" }),
  phases: {
    /** One phase: read the memos, then either settle on the stored receipt or run the memo-keyed effect. */
    promote: async (task, runtime, context) => {
      const planId = task.input.planId;
      const workspace = task.input.workspace;

      const stored = await runtime.memo<PromoteReceipt>(RECEIPT_MEMO, context);
      if (stored !== undefined) {
        // The effect completed in an earlier invocation: the receipt, not git, is the fact.
        await settle(runtime, planId, { ok: true, result: { planId, ...stored } }, context);
        return;
      }

      if (workspace.kind !== "worktree") {
        await settle(
          runtime,
          planId,
          {
            ok: false,
            message: "PROMOTE needs a worktree workspace: a container ref is not a git checkout this host can promote.",
            detail: { planId, workspace },
          },
          context,
        );
        return;
      }

      const env = await runtime.env(context);
      if (env === undefined) {
        await settle(
          runtime,
          planId,
          {
            ok: false,
            message: "The phase conversation has no environment, so PROMOTE cannot reach the worktree.",
            detail: { planId, workspace },
          },
          context,
        );
        return;
      }

      const intent = await runtime.memo<EffectKey>(EFFECT_MEMO, context);
      let key: EffectKey;
      if (intent === undefined) {
        const found = await discover(env, workspace.path, context);
        if (!found.ok) {
          await settle(runtime, planId, { ok: false, message: found.message, detail: { planId } }, context);
          return;
        }
        // First write wins, before any effect command runs: a crash after this write can never re-run the merge
        // unverified, because the resumed invocation sees the key and verifies instead.
        key = await runtime.memo<EffectKey>(EFFECT_MEMO, found.key, context);
      } else {
        key = intent;
        // Resume: inspect before running anything. A landed effect must not sweep post-crash worktree edits into
        // a second commit, so this branch may read git but never `add`, `commit`, or `merge`.
        const observed = await inspect(env, key, context);
        if (!observed.ok) {
          await settle(
            runtime,
            planId,
            { ok: false, message: observed.message, detail: { planId, effect: key } },
            context,
          );
          return;
        }
        // A tip still equal to the keyed pre-effect tip means the commit step never ran (the crash preceded the
        // first command), even when that branch point is already an ancestor of the target.
        const commitStepRan = key.base === undefined || observed.tip !== key.base;
        if (observed.landed && commitStepRan) {
          const receipt = await receiptAt(env, key, true, context);
          if (!receipt.ok) {
            await settle(
              runtime,
              planId,
              { ok: false, message: receipt.message, detail: { planId, effect: key } },
              context,
            );
            return;
          }
          const storedReceipt = await runtime.memo<PromoteReceipt>(RECEIPT_MEMO, receipt.receipt, context);
          await settle(runtime, planId, { ok: true, result: { planId, ...storedReceipt } }, context);
          return;
        }
      }

      const applied = await apply(env, key, planId, context);
      if (!applied.ok) {
        await settle(
          runtime,
          planId,
          { ok: false, message: applied.message, detail: { planId, effect: key } },
          context,
        );
        return;
      }

      // The receipt is memoized before the outcome commit, so the next invocation settles from it without git.
      const receipt = await runtime.memo<PromoteReceipt>(RECEIPT_MEMO, applied.receipt, context);
      await settle(runtime, planId, { ok: true, result: { planId, ...receipt } }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
  /** Version 1 is the first definition; a bump replaces these casts with a real conversion. */
  migrate: (input, checkpoint) => ({
    input: input as unknown as PromoteInput,
    checkpoint: checkpoint as PromoteCheckpoint,
  }),
});
