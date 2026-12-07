/**
 * SandboxDoc — where one phase conversation's tools are allowed to run.
 *
 * Why: a job's files live in a worktree (or container) resolved from the conversation the tool call
 * belongs to, never from ambient process state. `fork: "current"` is what makes an intra-phase retry
 * fork land in the same workspace as the attempt it branched from (decision D1). A null reference
 * means "not resolved yet", and the env callback fails closed on it.
 *
 * Depends on: pi-durable's document DSL. Consumer: the composition root's `env` callback, plus the
 * phase task that creates the conversation and writes this document.
 */
import { defineDoc } from "@earendil-works/pi-durable";

/** A workspace reference the environment builder can open. */
export type SandboxRef =
  | {
      kind: "worktree";
      path: string;
      /** Resolved by the sandbox that creates the worktree; a plan that only names a path leaves it unset. */
      branch?: string;
    }
  | { kind: "container"; id: string };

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
  // Unresolved: the env callback returns no environment, so tools fail closed.
  initial: () => ({ ref: null, createdAt: 0 }),
  // One write per phase conversation; never large enough to need a checkpoint policy.
  checkpointWhen: () => false,
});
