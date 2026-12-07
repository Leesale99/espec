/**
 * The projection zone, end to end: a real dashboard over a real loop, rendering committed facts and nothing else.
 *
 * Why: rule 7 says a UI is watches and rendering, and gate actions are verbs it must never execute. This suite
 * drives the actual controller through `openEspec` (backlog → spec gate → promote gate → terminal, plus a
 * disapproval into `needs-human`) and asserts that the rendered text contains the plan summary, the current phase,
 * the frozen approved plan, the proof verdict, and the one verb a human should run — byte-identical across two
 * renders of the same committed state. A recording controller that refuses every verb proves the dashboard called
 * no verb at all: a call would both land in the log and throw.
 *
 * Depends on: the composition barrel (`openEspec`, `createDashboardSource`), the UI barrel (`currentDashboard`,
 * `followDashboard`), and the installed pi-durable/pi-ai surfaces for waiting and the faux model. Tests may observe
 * the Harness directly; clients (and the dashboard) get only the source.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { Harness, TaskGraphNode, TaskId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  createDashboardSource,
  openEspec,
  type Controller,
  type EspecMachine,
} from "../src/composition/index.ts";
import type { PlanContent } from "../src/state/index.ts";
import { currentDashboard, followDashboard } from "../src/ui/index.ts";

const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

const PLAN: PlanContent = {
  summary: "Add a greeting helper and cover it with a test.",
  steps: [
    { action: "Add greet(name) to src/greet.ts", files: ["src/greet.ts"] },
    { action: "Assert greet output in tests/greet.test.ts", files: ["tests/greet.test.ts"] },
  ],
  capture: { command: "pnpm test" },
  prove: [{ name: "tests", command: "pnpm prove" }],
  workspace: "/workspace/plan-greeting",
};

/**
 * The phase and promotion command runner: RED's capture always fails (so it captures), PROVE's check passes, and git
 * answers as one worktree with a fast-forwardable `main` would, so PROMOTE reaches its terminal receipt. The git
 * state is scripted here because this suite is about the projection, not the merge; the real merge is
 * `tests/prove-promote.test.ts`.
 */
function scriptedEnv(cwd: string): ExecutionEnv {
  const ok = (exitCode = 0): { ok: true; value: { exitCode: number } } => ({ ok: true, value: { exitCode } });
  return {
    id: "espec-ui-test-env",
    cwd,
    exec: async (command, options, context) => {
      const text = Array.isArray(command) ? command.join(" ") : command;
      const emit = (output: string): void => {
        options?.onOutput?.(output, context, { stream: "stdout" });
      };
      if (!text.startsWith("git ")) {
        const failing = text === "pnpm test";
        emit(failing ? "not ok 1 - greet returns a greeting\n" : "ok 1 - greet returns a greeting\n");
        return ok(failing ? 1 : 0);
      }
      if (text.includes("--git-common-dir")) {
        emit("feature\n/repo/.git\n");
      } else if (text.includes("rev-parse --abbrev-ref HEAD")) {
        emit("main\n");
      } else if (text.includes("merge-base --is-ancestor")) {
        return ok(1);
      } else if (text.includes("rev-parse HEAD")) {
        emit("417b0b1\n");
      }
      return ok();
    },
  } as unknown as ExecutionEnv;
}

/** Open the real machine over a real session directory with the faux model and the scripted command runner. */
async function openMachine(sessionDir: string, responses: readonly FauxResponseStep[]): Promise<EspecMachine> {
  const faux = fauxProvider();
  faux.setResponses([...responses]);
  const models = createModels();
  models.setProvider(faux.provider);
  return openEspec({
    sessionDir,
    models,
    context: BACKGROUND_CONTEXT,
    agent: { model: FAUX_MODEL },
    environment: (ref) => scriptedEnv(ref.path),
  });
}

/** Resolve with a task-graph node once it matches; the observation's baseline covers an earlier transition. */
async function untilTask(
  harness: Harness,
  id: TaskId,
  matches: (node: TaskGraphNode) => boolean,
): Promise<TaskGraphNode> {
  let settle = (_node: TaskGraphNode): void => undefined;
  let fail = (_reason: unknown): void => undefined;
  const reached = new Promise<TaskGraphNode>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  const observation = await harness.observeTaskGraph(
    {
      advance(call) {
        if (call.kind === "failed") {
          fail(call.error);
          return;
        }
        const node = call.value.tasks[String(id)];
        if (node !== undefined && matches(node)) settle(node);
      },
      end(end) {
        fail(new Error(`task graph observation ended: ${end.kind}`));
      },
    },
    BACKGROUND_CONTEXT,
  );
  try {
    const node = observation.value.tasks[String(id)];
    if (node !== undefined && matches(node)) return node;
    return await reached;
  } finally {
    observation.detach();
  }
}

/** Wait for the job to sleep in one phase. */
function parkedIn(harness: Harness, id: TaskId, phase: string): Promise<TaskGraphNode> {
  return untilTask(harness, id, (node) => node.state.status === "sleeping" && node.state.phase === phase);
}

/** One plan's rendered block, so an assertion can say "this plan is done" without another plan's lines interfering. */
function block(text: string, planId: string): string {
  const marker = `plan ${planId}\n`;
  const start = text.indexOf(marker);
  assert.ok(start >= 0, `the dashboard should render plan ${planId}`);
  const rest = text.slice(start + marker.length);
  const next = rest.search(/\nplan /);
  return next === -1 ? rest : rest.slice(0, next);
}

/**
 * The machine with a controller that records and refuses every verb. The dashboard receives this machine, so a
 * call would both land in `calls` and throw instead of succeeding; the real controller separately drives the loop.
 * Every controller key is replaced, so `Object.keys(machine.controller)` still exposes the genuine verb set.
 */
function verbless(machine: EspecMachine): { machine: EspecMachine; calls: string[] } {
  const calls: string[] = [];
  const controller = Object.fromEntries(
    Object.keys(machine.controller).map((verb) => [
      verb,
      () => {
        calls.push(verb);
        throw new Error(`the dashboard invoked controller.${verb}`);
      },
    ]),
  ) as unknown as Controller;
  return { machine: { ...machine, controller }, calls };
}

/** Poll a predicate with a bound, for watch-driven assertions that have no promise to await. */
async function waitFor(check: () => boolean, what: string): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function dispose(machine: EspecMachine | undefined, dir: string): Promise<void> {
  await machine?.close();
  await rm(dir, { recursive: true, force: true });
}

test("the dashboard renders the whole loop and never executes a verb", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-ui-loop-"));
  let machine: EspecMachine | undefined;
  try {
    machine = await openMachine(dir, [
      fauxAssistantMessage("Wrote tests/greet.test.ts; the suite fails as the plan requires."),
      fauxAssistantMessage("Implemented greet; the suite is green."),
      fauxAssistantMessage("Wrote the second plan's failing suite."),
    ]);
    const opened = machine;

    const jobOne = await opened.controller.commitPlan("plan-one", PLAN);
    const jobTwo = await opened.controller.commitPlan("plan-two", {
      ...PLAN,
      summary: "Second plan: cover the error path.",
    });
    await parkedIn(opened.harness, jobOne, "plan-gate");
    await parkedIn(opened.harness, jobTwo, "plan-gate");

    // From here on the dashboard sees only this recording machine; the real controller drives the loop.
    const spy = verbless(opened);
    const source = createDashboardSource(spy.machine);

    // Backlog: two committed plans, both parked in plan-gate, both waiting on `start`.
    const backlog = await currentDashboard(source);
    assert.equal(backlog, await currentDashboard(source), "the same committed state renders identically");
    assert.match(backlog, /^plans: 2 \(backlog: 2\)$/m);
    assert.match(block(backlog, "plan-one"), /summary: Add a greeting helper and cover it with a test\./);
    assert.match(block(backlog, "plan-one"), /phase: plan-gate/);
    assert.match(block(backlog, "plan-one"), /path: \[plan-gate\] → red → spec-gate/);
    assert.match(block(backlog, "plan-one"), /waiting on verb: start/);
    assert.match(block(backlog, "plan-one"), /approved plan: none/);

    // Mid-job at the spec gate: the current phase is bracketed, the start receipt and RED run are rendered.
    assert.equal(await opened.controller.start("plan-one", { by: "test" }), "delivered");
    await parkedIn(opened.harness, jobOne, "spec-gate");
    const spec = await currentDashboard(source);
    assert.equal(spec, await currentDashboard(source), "the same committed state renders identically");
    const atSpec = block(spec, "plan-one");
    assert.match(atSpec, /phase: spec-gate/);
    assert.match(atSpec, /path: plan-gate → red → \[spec-gate\] → green/);
    assert.match(atSpec, /gates: start=yes approve=none promote=no human=none/);
    assert.match(atSpec, /runs: red#1 \(conversation \d+, requestId espec\.red:plan-one:1\)/);
    assert.match(atSpec, /approved plan: none/);
    assert.match(atSpec, /waiting on verb: approve/);
    assert.match(block(spec, "plan-two"), /waiting on verb: start/, "the unstarted sibling still waits on start");

    // Approval freezes the plan into the JobDoc and PROVE's receipt reaches the promote gate.
    assert.equal(await opened.controller.approve("plan-one", { approved: true, note: "looks right" }), "delivered");
    await parkedIn(opened.harness, jobOne, "promote-gate");
    const approved = await currentDashboard(source);
    assert.equal(approved, await currentDashboard(source), "the same committed state renders identically");
    const atPromote = block(approved, "plan-one");
    assert.match(
      atPromote,
      /^  path: plan-gate → red → spec-gate → green → prove → \[promote-gate\] → promote → terminal \| needs-human$/m,
    );
    assert.match(atPromote, /gates: start=yes approve=approved promote=no human=none/);
    assert.match(atPromote, /approved plan: frozen \(2 steps\)/);
    assert.match(atPromote, /attempts: red=1 green=1 prove=1/);
    assert.match(
      atPromote,
      /^  runs: red#1 \(conversation \d+, requestId espec\.red:plan-one:1\) ended=\d{4}-[^)]+; green#1 \(conversation \d+, requestId espec\.green:plan-one:1\) ended=\d{4}-[^)]+; prove#1 \(conversation \?, requestId \?\) ended=\d{4}-[^)]+$/m,
    );
    assert.match(atPromote, /proof: passed \(attempt 1, 1 check\)/);
    assert.match(atPromote, /waiting on verb: promote/);

    // Promotion is the one external effect; the job ends terminal and nothing is waiting on a verb.
    assert.equal(await opened.controller.promote("plan-one", { by: "test" }), "delivered");
    await opened.harness.waitForTask(jobOne, BACKGROUND_CONTEXT);
    const proved = await currentDashboard(source);
    assert.equal(proved, await currentDashboard(source), "the same committed state renders identically");
    const atTerminal = block(proved, "plan-one");
    assert.match(atTerminal, /phase: terminal \(proved\)/);
    assert.match(atTerminal, /path: plan-gate → red → spec-gate → green → prove → promote-gate → promote → \[terminal\]/);
    assert.match(atTerminal, /promotion: 417b0b1 feature → main/);
    assert.doesNotMatch(atTerminal, /waiting on verb:/, "a terminal job awaits no verb");

    // A disapproved spec gate parks the second job for a human, and the dashboard names both park exits.
    assert.equal(await opened.controller.start("plan-two", { by: "test" }), "delivered");
    await parkedIn(opened.harness, jobTwo, "spec-gate");
    assert.equal(await opened.controller.approve("plan-two", { approved: false, note: "spec is vague" }), "delivered");
    await parkedIn(opened.harness, jobTwo, "needs-human");
    const parked = await currentDashboard(source);
    assert.equal(parked, await currentDashboard(source), "the same committed state renders identically");
    const atHuman = block(parked, "plan-two");
    assert.match(atHuman, /phase: needs-human \(parked\)/);
    assert.match(
      atHuman,
      /^  path: plan-gate → red → spec-gate → green → prove → promote-gate → promote → terminal \| \[needs-human\]$/m,
    );
    assert.match(atHuman, /gates: start=yes approve=rejected promote=no human=none/);
    assert.match(atHuman, /approved plan: none/);
    assert.match(atHuman, /proof: none/);
    assert.match(atHuman, /waiting on verb: intervene \| retry/);
    assert.match(block(parked, "plan-one"), /phase: terminal \(proved\)/);

    assert.deepEqual(spy.calls, [], "the dashboard executed no controller verb");
  } finally {
    await dispose(machine, dir);
  }
});

test("followDashboard re-renders on a committed plan amendment", async () => {
  const dir = await mkdtemp(join(tmpdir(), "espec-ui-follow-"));
  let machine: EspecMachine | undefined;
  try {
    machine = await openMachine(dir, []);
    const opened = machine;
    const jobTaskId = await opened.controller.commitPlan("plan-live", PLAN);
    await parkedIn(opened.harness, jobTaskId, "plan-gate");

    // The follow subscription sees the same recording machine; a verb it executed would be logged and thrown.
    const spy = verbless(opened);
    const source = createDashboardSource(spy.machine);
    const renders: string[] = [];
    const stop = followDashboard(source, (text) => renders.push(text));
    try {
      await waitFor(() => renders.length >= 1, "the first dashboard render");
      assert.match(renders[0] ?? "", /plan plan-live/);

      // An amendment writes PlanDoc and nothing else; the commit observer must still tick the projection.
      await opened.controller.amendPlan("plan-live", { ...PLAN, summary: "Amended plan summary." });
      await waitFor(
        () => renders.some((text) => text.includes("Amended plan summary.")),
        "a render after the amendment",
      );
      const latest = renders[renders.length - 1] ?? "";
      assert.match(latest, /summary: Amended plan summary\./);
      assert.match(latest, /amended /, "the block notes the amendment time");
      assert.deepEqual(spy.calls, [], "the follow subscription executed no controller verb");
    } finally {
      stop();
    }
  } finally {
    await dispose(machine, dir);
  }
});
