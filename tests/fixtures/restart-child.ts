/**
 * The crash fixture for the restart-limit case: open the session, start the job, and die while RED is provisioning.
 *
 * What: `node tests/fixtures/restart-child.ts <dir> <planId>` opens the session at `<dir>` without the composition's
 * lock (a deliberate, sanctioned test exception: a real crash never releases a lock, so production code must, while this
 * fixture can only simulate the crash by bypassing it), resumes scheduling, delivers `StartRequest`, and announces
 * `ready` from inside RED's `prepareJob` before hanging forever — the parent kills the process there, so the durable
 * record is left `running` and the next open counts the restart.
 * Why: a graceful `Harness.close()` writes a stopped task back as `pending` ("a close is not a crash"), so the restart
 * limit cannot be observed in one process at all. This fixture is the smallest honest crash: the process really does
 * stop mid-invocation, and the real-kill drill remains Phase 10's job (design §10.2).
 * Depends on: `tests/helpers/harness.ts` (openSqlite), `plan.ts` (the workflow registry), the state barrel, and the
 * faux model helper. Consumers: `tests/composition.test.ts` only.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PlanDoc, StartRequest, planSignalKey, type JobBackend } from "../../src/state/index.ts";
import { fauxModel } from "../helpers/faux.ts";
import { openSqlite } from "../helpers/harness.ts";
import { sandboxEnv, workflowRegistry } from "../helpers/plan.ts";

const [dir, planId] = process.argv.slice(2);
if (dir === undefined || planId === undefined) throw new Error("usage: restart-child <dir> <planId>");

/** The crash backend: provision a placeholder directory, announce, and never return from the effect. */
const backend: JobBackend = {
	name: "crash",
	async prepareJob(input) {
		mkdirSync(join(dir, "child-worktrees", input.planId), { recursive: true });
		process.stdout.write("ready\n");
		await new Promise<never>(() => {});
	},
	envFor: () => undefined,
	verify: async () => ({ kind: "unknown" }),
	land: async () => {
		throw new Error("the crash fixture never lands");
	},
	close: async () => {},
};

const { harness } = await openSqlite(dir, {
	registry: workflowRegistry({ planId, backend }),
	models: fauxModel([]).models,
	env: sandboxEnv(backend),
});
const plan = await harness.snapshot(PlanDoc, planId, BACKGROUND_CONTEXT);
if (plan === undefined) throw new Error(`plan ${planId} was never admitted`);
await harness.signal(plan.jobTaskId, StartRequest, planSignalKey(planId), { by: "crash", at: 0 }, BACKGROUND_CONTEXT);
// The blocked prepareJob keeps RED's invocation alive; the parent's SIGKILL is the crash.
await new Promise<never>(() => {});
