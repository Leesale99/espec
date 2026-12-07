/**
 * The environment callback: a conversation's `SandboxDoc` becomes its `ExecutionEnv`, or nothing.
 *
 * Why: tools and evidence checks must run in the phase's workspace resolved from the conversation they belong
 * to, never from ambient process state. The engine calls this at each use, so a retry fork that inherited a
 * `SandboxDoc` resolves the same workspace with no extra bookkeeping. Failing closed is the security property:
 * a missing document, a null ref, a ref kind this host cannot realize, or a factory that throws yields no
 * environment, and every tool that needs one reports that it cannot run rather than touching the host. A factory
 * throw is reported through the Harness's own report channel and then swallowed: an environment that cannot be
 * built is a typed missing-environment outcome for the check or tool, not an opaque task fault and restart loop.
 *
 * Depends on: pi-durable's `ExecutionEnv`, its Node environment, and the state barrel's `SandboxDoc`.
 * Consumers: `main.ts` builds the Harness option; tests may substitute the factory to script a fake env.
 */
import type { EnvTarget, HarnessOptions } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { SandboxDoc, type SandboxRef } from "../state/index.ts";

/** Builds the environment for one resolved sandbox; a test or a container host substitutes this. */
export type SandboxEnvironmentFactory = (
  ref: SandboxRef,
  target: EnvTarget,
) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;

/** The exact shape `Harness.open()` accepts for its `env` option. */
export type EnvironmentResolver = NonNullable<HarnessOptions["env"]>;

/** The Harness's non-fatal report callback, as `main.ts` already accepts it. */
type ReportHandler = NonNullable<HarnessOptions["onReport"]>;

/** The host's own realization of a ref: a local worktree, or nothing for a kind it cannot run. */
function defaultEnvironment(ref: SandboxRef): ExecutionEnv | undefined {
  if (ref.kind === "worktree") return new NodeExecutionEnv({ cwd: ref.path });
  // No container runtime is wired yet. Failing closed keeps tools from running on the host by accident.
  return undefined;
}

/**
 * Build the Harness environment callback. The document is read from the conversation the call is for; an
 * absent document or a null `ref` returns `undefined` before a factory is consulted. A factory failure is
 * reported as a host callback error and then fails closed, so the task that needed the environment settles a
 * typed missing-environment outcome instead of crashing.
 */
export function createSandboxEnvironment(
  factory?: SandboxEnvironmentFactory,
  report?: ReportHandler,
): EnvironmentResolver {
  return async (target, context) => {
    const sandbox = await target.read.snapshot(SandboxDoc, target.conversationId, context);
    const ref = sandbox?.ref;
    if (ref === undefined || ref === null) return undefined;
    try {
      return factory !== undefined ? await factory(ref, target) : defaultEnvironment(ref);
    } catch (error) {
      report?.({ kind: "host_error", callback: "env", error });
      return undefined;
    }
  };
}
