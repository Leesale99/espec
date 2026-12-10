/**
 * The crash host: one child process that opens the session's SQLite file, drives one effect window, and SIGKILLs itself.
 *
 * What: `node tests/helpers/crash-host.ts <mode> <dir> <planId> [args]` opens the session at `<dir>` without the
 * composition's lock (the sanctioned test exception restart-child established: a real crash never releases a lock, so the
 * next open must find a stale one, while a fixture can only reproduce the crash by bypassing it), builds the workflow
 * registry around a backend whose one effect is wrapped, and announces `ready` from *inside* that effect after the real
 * work completed and before its outcome commit could run. Modes:
 * - `check <dir> <planId>`: deliver `StartRequest`, run RED until its capture check's command returned, then die.
 * - `promote <dir> <planId> <repository> <worktrees> <base>`: deliver `PromoteRequest`, let the real merge land, then die.
 * - `promote-abort <dir> <planId> <repository> <worktrees> <base>`: as `promote`, but request the job's abort once the
 *   merge is in and die only after the promote child carries its durable abort mark — the crash between effect and
 *   handler, where no handler ever runs.
 * - `hold-red <dir> <planId>`: deliver `StartRequest` and die inside RED's `prepareJob`, leaving one live run.
 * Why: the effect sandwich's windows are process-death windows (design §10.2). A graceful close is not a crash, and an
 * in-process gate only simulates one; this host makes the death real and deterministic, and the parent reopens the same
 * SQLite file to observe what survived.
 * Depends on: node's `fs`/`path`, pi-durable's env entry (the real command executor), the composition's host git backend,
 * and the harness/plan/faux helpers. Consumers: `tests/helpers/crash.ts` (the parent driver) only.
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Result, ExecutionError, ShellExecOptions, ShellExecResult } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHostBackend } from "../../src/composition/backend-git.ts";
import {
	PlanDoc,
	PromoteRequest,
	StartRequest,
	jobBranch,
	planSignalKey,
	type JobBackend,
	type JobExecutionEnv,
	type JobLandInput,
	type JobLandResult,
	type SandboxRef,
} from "../../src/state/index.ts";
import type { Harness } from "@earendil-works/pi-durable";
import { fauxModel } from "./faux.ts";
import { openSqlite } from "./harness.ts";
import { sandboxEnv, workflowRegistry } from "./plan.ts";

const [mode, dir, planId, ...rest] = process.argv.slice(2);
if (mode === undefined || dir === undefined || planId === undefined) {
	throw new Error("usage: crash-host <check|promote|promote-abort|hold-red> <dir> <planId> [args]");
}

/**
 * Announce the kill point and die by a real SIGKILL.
 *
 * The write callback runs once the readiness line reached the OS, so the parent cannot miss it; the promise that follows
 * never resolves, so even a delayed signal cannot let the invocation reach its outcome commit.
 */
function announceAndDie(): void {
	process.stdout.write("ready\n", () => {
		process.kill(process.pid, "SIGKILL");
	});
}

/** A `NodeExecutionEnv` that runs the real command and then dies instead of returning it to the check. */
class KillingEnv extends NodeExecutionEnv {
	private armed = true;

	override async exec(
		command: string | readonly string[],
		options: ShellExecOptions | undefined,
		context: Context,
	): Promise<Result<ShellExecResult, ExecutionError>> {
		const result = await super.exec(command, options, context);
		if (this.armed) {
			this.armed = false;
			announceAndDie();
			await new Promise<never>(() => {});
		}
		return result;
	}
}

/**
 * A workspace backend that needs no git: one directory per plan under `<dir>/work`, real Node environments for its refs.
 *
 * The paths live inside the session directory, so the parent that reopens the same SQLite file resolves the committed
 * `SandboxDoc` to a directory that still exists after this process died.
 */
function workspaceBackend(env: (cwd: string) => JobExecutionEnv): JobBackend {
	return {
		name: "crash",
		async prepareJob(input) {
			const root = join(dir as string, "work", input.planId);
			mkdirSync(join(root, "spec"), { recursive: true });
			mkdirSync(join(root, "src"), { recursive: true });
			mkdirSync(join(root, "union"), { recursive: true });
			return {
				planId: input.planId,
				branch: jobBranch(input.planId),
				base: "0".repeat(40),
				spec: { kind: "worktree", path: join(root, "spec") },
				src: { kind: "worktree", path: join(root, "src") },
				union: { kind: "union", path: join(root, "union"), worktrees: [join(root, "spec"), join(root, "src")] },
			};
		},
		envFor(ref: SandboxRef): JobExecutionEnv | undefined {
			return ref.kind === "sandbox" ? undefined : env(ref.path);
		},
		land: (): Promise<JobLandResult> => Promise.reject(new Error("the crash host never lands")),
		verify: async () => ({ kind: "unknown" }),
		close: async () => undefined,
	};
}

/** The promote host's backend: the real git backend with the one effect wrapped around the crash point. */
function promoteBackend(input: {
	repository: string;
	worktrees: string;
	base: string;
	abort: boolean;
	live: { harness?: Harness; jobTaskId?: number };
}): JobBackend {
	const host = createHostBackend({ repository: input.repository, worktrees: input.worktrees, base: input.base });
	return {
		name: host.name,
		prepareJob: (prepare) => host.prepareJob(prepare),
		envFor: (ref) => host.envFor(ref),
		verify: (probe) => host.verify(probe),
		close: (ref) => host.close(ref),
		async land(landing: JobLandInput): Promise<JobLandResult> {
			const result = await host.land(landing);
			if (input.abort) {
				await requestAbortAndWaitForMark(input.live);
			}
			announceAndDie();
			await new Promise<never>(() => {});
			return result;
		},
	};
}

/**
 * Mark the job aborted and wait until the promote child carries the durable mark, without awaiting the cascade.
 *
 * `abortTask` cannot resolve while this invocation is still inside the effect it is draining; the durable mark is the
 * fact that matters, and it is observable on the child record before the running invocation ends.
 */
async function requestAbortAndWaitForMark(live: { harness?: Harness; jobTaskId?: number }): Promise<void> {
	const harness = live.harness;
	const jobTaskId = live.jobTaskId;
	if (harness === undefined || jobTaskId === undefined) throw new Error("the crash host opened no session to abort");
	void harness.abortTask(jobTaskId as never, BACKGROUND_CONTEXT).catch(() => undefined);
	const deadline = Date.now() + 10_000;
	for (;;) {
		const job = await harness.getTask(jobTaskId as never, BACKGROUND_CONTEXT);
		const child = job?.state.status === "waiting" ? job.state.on[0] : undefined;
		if (child !== undefined) {
			const record = await harness.getTask(child, BACKGROUND_CONTEXT);
			if (record?.abortRequested === true) return;
		}
		if (Date.now() >= deadline) throw new Error("the promote child never carried its abort mark");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

/** Open the session and resolve the admitted job the parent left parked. */
async function open(backend: JobBackend) {
	const { harness } = await openSqlite(dir as string, {
		registry: workflowRegistry({ planId: planId as string, backend }),
		models: fauxModel([fauxAssistantMessage("The crash host's model answer.")]).models,
		env: sandboxEnv(backend),
	});
	const plan = await harness.snapshot(PlanDoc, planId as string, BACKGROUND_CONTEXT);
	if (plan === undefined) throw new Error(`plan ${planId} was never admitted`);
	return { harness, jobTaskId: plan.jobTaskId };
}

if (mode === "hold-red") {
	const backend = workspaceBackend((cwd) => new NodeExecutionEnv({ cwd }));
	const hanging: JobBackend = {
		...backend,
		async prepareJob(prepare) {
			const workspace = await backend.prepareJob(prepare);
			announceAndDie();
			await new Promise<never>(() => {});
			return workspace;
		},
	};
	const { harness, jobTaskId } = await open(hanging);
	await harness.signal(jobTaskId, StartRequest, planSignalKey(planId as string), { by: "crash", at: 0 }, BACKGROUND_CONTEXT);
	await new Promise<never>(() => {});
} else if (mode === "check") {
	const backend = workspaceBackend((cwd) => new KillingEnv({ cwd }));
	const { harness, jobTaskId } = await open(backend);
	await harness.signal(jobTaskId, StartRequest, planSignalKey(planId as string), { by: "crash", at: 0 }, BACKGROUND_CONTEXT);
	await new Promise<never>(() => {});
} else if (mode === "promote" || mode === "promote-abort") {
	const [repository, worktrees, base] = rest;
	if (repository === undefined || worktrees === undefined || base === undefined) {
		throw new Error(`usage: crash-host ${mode} <dir> <planId> <repository> <worktrees> <base>`);
	}
	const live: { harness?: Harness; jobTaskId?: number } = {};
	const backend = promoteBackend({ repository, worktrees, base, abort: mode === "promote-abort", live });
	const opened = await open(backend);
	live.harness = opened.harness;
	live.jobTaskId = opened.jobTaskId;
	await opened.harness.signal(
		opened.jobTaskId,
		PromoteRequest,
		planSignalKey(planId as string),
		{ by: "crash" },
		BACKGROUND_CONTEXT,
	);
	await new Promise<never>(() => {});
} else {
	throw new Error(`unknown crash mode ${mode}`);
}
