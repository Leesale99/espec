/**
 * The composition root: session → registry → Harness → root conversation → controller.
 *
 * Why: this is the only place where storage, the lock, the Harness, and the workflow meet. Callers (tests now,
 * a CLI or TUI later) receive plain values and verbs — never a storage or a registry they could mutate — so the
 * single-owner host stays the only writer and every client needs nothing but a verb (AGENTS.md ownership rules
 * 1 and 7, decision D5).
 *
 * Open order is load-bearing: the lock and storage come first, then the registry installs the context of every
 * already-admitted plan (the registry is process state; plans are durable), then `Harness.open` recovers the
 * session, the reserved root conversation is created or reacquired, and only then is scheduling enabled. A
 * reopened session therefore resumes the same task tree with its parked gates and receipts intact.
 *
 * Depends on: the composition files beside it, pi-durable's `Harness`, the state/workflow/context barrels.
 * Consumers: tests and the future host entrypoint; nothing here is a CLI.
 */
import { Harness } from "@earendil-works/pi-durable";
import type {
  AgentChange,
  Conversation,
  HarnessOptions,
  Storage,
} from "@earendil-works/pi-durable";
import { createSandboxEnvironment, type SandboxEnvironmentFactory } from "./environment.ts";
import { createEspecRegistry, installExistingPlans, installPlanContext } from "./registry.ts";
import { openSession } from "./session.ts";
import { createLiveSettings } from "./settings.ts";
import { createController, type Controller } from "./controller.ts";

/** The Harness context parameter, named once so this module imports no Chord type. */
type RunContext = Parameters<Harness["root"]>[0];

/** Everything a host may choose at open; no policy is invented beyond these. */
export type EspecOpenOptions = {
  /** The session directory to own: lock, then `session.sqlite` inside it. */
  readonly sessionDir: string;
  /** Model access for phase conversations; read at each use by the Harness. */
  readonly models: HarnessOptions["models"];
  /** The caller's cancellation scope, passed to every engine call. */
  readonly context: RunContext;
  /** The root conversation's agent, for example its model; applied only when the root is first created. */
  readonly agent?: AgentChange;
  /** A substitute environment factory (tests script one); defaults to real worktree environments. */
  readonly environment?: SandboxEnvironmentFactory;
  /** Live run settings; absent means the minimal live holder from `settings.ts`. */
  readonly settings?: HarnessOptions["settings"];
  /**
   * Clock for entry and signal stamps, and the Harness's own clock; defaults to `Date.now`. Both receive it, so a
   * controller receipt and a `TaskRuntime.now()` receipt are stamped on one time domain (sleep deadlines too).
   */
  readonly now?: () => number;
  /** Host failure sink, passed straight through to the Harness. */
  readonly onReport?: HarnessOptions["onReport"];
};

/** One open machine: durable state, the engine handle, the root conversation, and the verb set. */
export type EspecMachine = {
  readonly sessionDir: string;
  readonly storage: Storage;
  readonly harness: Harness;
  readonly root: Conversation;
  readonly controller: Controller;
  /** The caller's cancellation scope, kept so adapters (the dashboard source) deliver reads too. */
  readonly context: RunContext;
  /**
   * Close the Harness (which closes storage), then release the session lock. Idempotent: concurrent callers share
   * the one in-flight close and await it instead of returning before the lock is released.
   */
  close(): Promise<void>;
};

/** Open a machine over `sessionDir`, recovering whatever the previous process committed. */
export async function openEspec(options: EspecOpenOptions): Promise<EspecMachine> {
  const session = await openSession(options.sessionDir);
  let harness: Harness | undefined;
  try {
    const registry = createEspecRegistry();
    await installExistingPlans(registry, session.storage, options.context);

    const live = createLiveSettings();
    harness = await Harness.open(
      session.storage,
      {
        models: options.models,
        registry,
        settings: options.settings ?? live.current,
        env: createSandboxEnvironment(options.environment, options.onReport),
        // The same clock the controller stamps with: one time domain for entries and task receipts.
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.onReport === undefined ? {} : { onReport: options.onReport }),
      },
      options.context,
    );

    const root = await harness.root(
      options.context,
      options.agent === undefined ? undefined : { agent: options.agent },
    );
    harness.resume();

    const controller = createController({
      harness,
      root,
      context: options.context,
      ...(options.now === undefined ? {} : { now: options.now }),
      installPlan: (planId) => installPlanContext(registry, planId),
    });

    const opened = harness;
    let closing: Promise<void> | undefined;
    return {
      sessionDir: session.dir,
      storage: session.storage,
      harness: opened,
      root,
      controller,
      context: options.context,
      close(): Promise<void> {
        closing ??= (async () => {
          try {
            await opened.close(options.context);
          } finally {
            await session.close(options.context);
          }
        })();
        return closing;
      },
    };
  } catch (error) {
    // The open failure is the error the caller must see; a close failure while unwinding is secondary and must
    // not replace it (the original cause survives both cleanup steps).
    try {
      if (harness !== undefined) await harness.close(options.context);
    } catch {
      // Reported by the Harness itself; the open failure below is the one that explains this exit.
    }
    try {
      await session.close(options.context);
    } catch {
      // Same: preserve the open failure.
    }
    throw error;
  }
}
