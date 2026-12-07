/**
 * `run_tests` is pinned to the plan's declared command; the model supplies none.
 *
 * Why: the tool is a replay-safe progress check (decision D6), so its command must be durable, human-approved data
 * rather than a model argument — otherwise a crash rerun could re-execute anything the model wrote and the agent
 * could redefine what "the tests" are. This drives the real tool over a fake execution API and asserts the four
 * promises that fix: no `command` parameter, the plan's `capture.command` is what runs, the frozen approved plan
 * wins over a later amendment, and a plan without a capture command fails closed.
 *
 * Depends on: the context barrel's tool and context-extension name, the state vocabulary, and the installed
 * pi-durable surfaces. The fake API provides only the reads the tool performs (`agent`, `snapshot`, `env`).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { RunTestsTool, contextExtensionName } from "../src/context/index.ts";
import { JobDoc, PlanDoc, type JobDocValue, type PlanContent } from "../src/state/index.ts";

const planId = "plan-tool";

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [{ action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] }],
  capture: { command: "pnpm test:capture" },
};

/** The execution API the tool's `execute()` receives, narrowed to the parts this tool reads. */
type RunTestsApi = Parameters<typeof RunTestsTool.execute>[1];

type Fake = {
  readonly api: RunTestsApi;
  /** Every command the workspace environment was asked to run, in order. */
  readonly commands: string[];
};

/** A scripted execution API: one plan member, one job member, and an environment that records its commands. */
function fakeApi(options: { plan?: unknown; job?: unknown; contextExtension?: string }): Fake {
  const commands: string[] = [];
  const env = {
    id: "espec-run-tests-test-env",
    cwd: "/workspace/plan-tool",
    exec: async (command: string | readonly string[]) => {
      commands.push(Array.isArray(command) ? command.join(" ") : command);
      return { ok: true as const, value: { exitCode: 0 } };
    },
  } as unknown as ExecutionEnv;
  const extension = options.contextExtension ?? contextExtensionName(planId);
  const api = {
    env,
    now: () => 1,
    agent: async () => ({ extensions: [{ name: extension }] }),
    snapshot: async (token: { definition: { kind: string } }) =>
      token.definition.kind === JobDoc.definition.kind ? options.job : options.plan,
  } as unknown as RunTestsApi;
  return { api, commands };
}

/** The committed plan member, as a read returns it. */
function planMember(plan: PlanContent): unknown {
  return { plan, jobTaskId: 1, createdAt: 1, amendedAt: 1 };
}

/** The committed job member with the given frozen plan, or none. */
function jobMember(approved?: PlanContent): unknown {
  return {
    phase: approved === undefined ? "spec-gate" : "green",
    gates: {},
    approvedPlan: approved === undefined ? null : { plan: approved, key: planId, at: 1 },
    runs: [],
    attempts: { red: 1, green: 0, prove: 0 },
    outcome: null,
  } satisfies Partial<JobDocValue>;
}

/** Run the tool with the empty argument object the model now sends and return its result (it never parks). */
async function run(api: RunTestsApi) {
  const result = await RunTestsTool.execute({}, api, BACKGROUND_CONTEXT);
  assert.equal("kind" in result, false, "run_tests must return a result, never park");
  assert.equal("details" in result, true, "run_tests always reports details");
  return result as { isError?: boolean; details?: { command: string | null; failed: boolean }; output?: unknown };
}

test("run_tests takes no command and runs the plan's declared capture command", async () => {
  const parameters = RunTestsTool.parameters as { properties?: Record<string, unknown> };
  assert.deepEqual(
    Object.keys(parameters.properties ?? {}),
    ["timeoutMs"],
    "the schema exposes no command, so a model cannot choose one",
  );
  assert.equal(RunTestsTool.replay, "safe", "re-running the plan's own command twice is harmless");

  const { api, commands } = fakeApi({ plan: planMember(PLAN), job: jobMember() });
  const result = await run(api);

  assert.deepEqual(commands, ["pnpm test:capture"], "the plan's command is what ran");
  assert.equal(result.details?.command, "pnpm test:capture");
  assert.equal(result.details?.failed, false);
  assert.equal(result.isError, false);
});

test("run_tests runs the plan frozen at spec approval, not a later amendment", async () => {
  const approved: PlanContent = { ...PLAN, capture: { command: "pnpm test:approved" } };
  const amended: PlanContent = { ...PLAN, capture: { command: "pnpm test:amended" } };
  const { api, commands } = fakeApi({ plan: planMember(amended), job: jobMember(approved) });

  await run(api);

  assert.deepEqual(commands, ["pnpm test:approved"], "the frozen receipt wins over the amended plan document");
});

test("run_tests fails closed when the plan declares no capture command", async () => {
  const { capture: _capture, ...noCapture } = PLAN;
  const { api, commands } = fakeApi({ plan: planMember(noCapture), job: jobMember() });
  const result = await run(api);

  assert.deepEqual(commands, [], "no command is invented on the human's behalf");
  assert.equal(result.isError, true);
  assert.equal(result.details?.command, null);
  assert.equal(result.details?.failed, true);
  assert.match(JSON.stringify(result.output), /declares no capture command/);
});

test("run_tests fails closed without a plan context or a plan document", async () => {
  const uncontexted = fakeApi({ plan: planMember(PLAN), job: jobMember(), contextExtension: "espec-green" });
  const withoutContext = await run(uncontexted.api);
  assert.deepEqual(uncontexted.commands, []);
  assert.equal(withoutContext.isError, true);
  assert.equal(withoutContext.details?.command, null);
  assert.match(JSON.stringify(withoutContext.output), /no espec plan context/);

  const missing = fakeApi({ plan: undefined, job: undefined });
  const withoutPlan = await run(missing.api);
  assert.deepEqual(missing.commands, []);
  assert.equal(withoutPlan.isError, true);
  assert.equal(withoutPlan.details?.command, null);
  assert.match(JSON.stringify(withoutPlan.output), /is not committed/);
});
