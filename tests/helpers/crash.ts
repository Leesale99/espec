/**
 * The real-kill driver: start `tests/helpers/crash-host.ts`, wait for its `ready` line, SIGKILL it, return its output.
 *
 * What: `crashHost(mode, args)` spawns the crash host in a child process with the mode and arguments a drill names,
 * collects stdout/stderr, resolves once the host announced `ready` and then exited, and fails with the captured output
 * when the child exits early or never becomes ready inside the budget.
 * Why: a graceful `Harness.close()` writes a stopped task back as `pending` ("a close is not a crash"), so the effect
 * windows design §10.2 names can only be observed across a real process death mid-invocation. The host announces
 * readiness from inside the effect and kills itself; the driver's own kill is the fallback for a host that is about to
 * die anyway. One driver keeps the spawn/timeout/diagnostic shape in one place, so each drill reads as the window it
 * proves rather than as process plumbing.
 * Depends on: node's `child_process`, `url`, and the crash host script beside it. Consumers: `tests/drills.test.ts`.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The windows the crash host can open: one mode per drill. */
export type CrashMode = "check" | "promote" | "promote-abort" | "hold-red";

/** What a killed host left behind: everything it printed, for diagnostics and for a drill's own assertions. */
export type CrashRun = { output: string };

/** The host script: a sibling of this file, run by the same Node that runs the suite (native TypeScript stripping). */
const HOST = fileURLToPath(new URL("./crash-host.ts", import.meta.url));

/** How long a host may take to reach its kill point before the drill fails instead of hanging CI. */
const DEFAULT_BUDGET_MS = 30_000;

/**
 * Run one crash window and return once the host is dead.
 *
 * The readiness line is printed from inside the effect, after the real effect completed and before its outcome commit
 * could run, so a `ready` observation is the window itself. The child is always killed in `finally`, so a failing
 * assertion elsewhere cannot leave a stray process holding the session's SQLite file.
 */
export async function crashHost(
	mode: CrashMode,
	args: readonly string[],
	budgetMs: number = DEFAULT_BUDGET_MS,
): Promise<CrashRun> {
	const child = spawn(process.execPath, [HOST, mode, ...args], { stdio: ["ignore", "pipe", "pipe"] });
	let output = "";
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		output += chunk;
	});
	child.stderr.on("data", (chunk: string) => {
		output += chunk;
	});
	try {
		await new Promise<void>((resolve, reject) => {
			let ready = false;
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (error?: Error): void => {
				if (settled) return;
				settled = true;
				if (timer !== undefined) clearTimeout(timer);
				if (error === undefined) resolve();
				else reject(error);
			};
			timer = setTimeout(() => {
				finish(
					new Error(`the crash host (${mode}) did not become ready within ${budgetMs}ms; output: ${JSON.stringify(output)}`),
				);
			}, budgetMs);
			child.stdout.on("data", () => {
				if (!ready && output.includes("ready")) {
					ready = true;
					finish();
				}
			});
			child.once("exit", (code, signal) => {
				finish(
					new Error(
						`the crash host (${mode}) exited before it was ready (code ${String(code)}, signal ${String(signal)}); output: ${JSON.stringify(output)}`,
					),
				);
			});
		});
	} finally {
		child.kill("SIGKILL");
		await new Promise<void>((resolve) => {
			if (child.exitCode !== null || child.signalCode !== null) resolve();
			else child.once("exit", () => resolve());
		});
	}
	return { output };
}
