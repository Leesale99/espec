/**
 * SandboxDoc — where one phase conversation's tools are allowed to run.
 *
 * What: the conversation-scoped `espec.sandbox` document whose single latest value is a workspace reference, or null
 * while nothing resolved one.
 * Why: a job's files live in a worktree, a sandbox, or a union view of both, resolved from the conversation the tool
 * call belongs to and never from ambient process state; `fork: "current"` is what makes an intra-phase retry land in
 * the same workspace as the attempt it branched from (D1). The reference is the backend's (D23): this file names the
 * three shapes a host backend can hand back, and `composition/backend-git.ts` gives them their concrete semantics —
 * the host's union view is a third checkout with both diffs applied, not a merge. A null reference means "not
 * resolved yet", and the env callback fails closed on it.
 * Depends on: pi-durable's document DSL only. Consumers: the composition root's `env` callback, and the phase task
 * that creates the conversation and writes this document.
 */
import { defineDoc } from "@earendil-works/pi-durable";

/**
 * The workspace a phase conversation works in, as its backend describes it.
 *
 * `worktrees` is a plain tuple rather than a `readonly` one because pi-durable document values are plain JSON and
 * `readonly` arrays do not satisfy its `JsonObject` constraint; the value is never mutated after the write.
 */
export type SandboxRef =
  | {
      kind: "worktree";
      path: string;
      /** The branch checked out there, when the backend created one; a plain directory leaves it unset. */
      branch?: string;
    }
  | {
      kind: "union";
      path: string;
      /** The two checkouts the union view overlays, in the backend's order (typically `[spec, green]`). */
      worktrees: [string, string];
    }
  | { kind: "sandbox"; id: string };

/** The conversation's workspace, latest value only; retries fork it as it stands. */
export type SandboxDocValue = {
  ref: SandboxRef | null;
  createdAt: number;
};

export const SandboxDoc = defineDoc<SandboxDocValue>({
  kind: "espec.sandbox",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  // Unresolved: the env callback returns no environment, so tools fail closed before a phase can run anywhere.
  initial: () => ({ ref: null, createdAt: 0 }),
  // One write per phase conversation; never large enough to need a checkpoint policy.
  checkpointWhen: () => false,
});
