/**
 * SandboxDoc — where one phase conversation's tools may run: a workspace reference, or null while nothing resolved
 * one. `fork: "current"` keeps an intra-phase retry in the same workspace (D1), and a null reference fails closed.
 */
import { defineDoc } from "@earendil-works/pi-durable";

/**
 * The workspace a phase conversation works in, as its backend describes it. `worktrees` is a plain tuple because
 * pi-durable document values are plain JSON; it is never mutated after the write.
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
