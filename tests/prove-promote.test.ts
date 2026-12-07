/**
 * The PROVE and PROMOTE slices, end to end on a real git repository: RED writes the failing test with its audited
 * `write` tool, GREEN implements, the plan's real commands prove it in the worktree, and one git effect fast-forwards
 * main.
 *
 * Why: these are the two phases whose authority is external — commands and a repository — so they are proven
 * against the real `NodeExecutionEnv` and real `git` in a temp repository with a real worktree, not against a
 * scripted runner. Five promises are observable here that no unit of the composition can show: RED authors its
 * suite and the audit journals the write; evidence checks run in the phase workspace and journal their outcomes into
 * `ProofDoc`; a failed proof parks a human with the receipt rather than a recomputation; the effect is memo-keyed so
 * a crash between effect and outcome can never merge twice and an abort mid-effect can never be read as proof; and
 * `failFast` short-circuits while `allSettled` evidence still accumulates.
 *
 * Depends on: the composition barrel (the real machine and verbs), the state/workflow barrels for the vocabulary,
 * and the installed pi-durable 1.8.0 surface. Reading task records through `tx` is deliberate test reach.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { ConversationRecord, Harness, TaskGraphNode, TaskId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openEspec, type EspecMachine } from "../src/composition/index.ts";
import { JobDoc, ProofDoc, ToolAudit, planSignalKey, type PlanContent } from "../src/state/index.ts";

const run = promisify(execFile);
const FAUX_MODEL = { provider: "faux", modelId: "faux-1" } as const;

/** The plan's one real command: node's own TAP reporter, so the capture check's default pattern sees `not ok`. */
const TEST_COMMAND = "node --test --test-reporter=tap tests/greet.test.js";

/**
 * The failing test RED's audited `write` tool authors in the worktree; the fixture no longer seeds it. The source is
 * required inside the test body on purpose — a missing module at load time makes node's test runner abort the file
 * without a TAP `not ok` line, which the capture check reads as "the suite did not run", not as the failure RED
 * captured.
 */
const FAILING_TEST = [
  'const test = require("node:test");',
  'const assert = require("node:assert");',
  'test("greet returns a greeting", () => {',
  '  const { greet } = require("../src/greet.js");',
  '  assert.equal(greet("Ada"), "Hello, Ada!");',
  "});",
  "",
].join("\n");

/** The source GREEN writes. */
const GREETING_SOURCE = 'exports.greet = (name) => `Hello, ${name}!`;\n';

/** RED authors the failing suite with its audited `write`, then GREEN writes the implementation and reports. */
function loopResponses(): FauxResponseStep[] {
  return [...redWritesTheSuite(), ...greenResponses()];
}

/** RED's turn is the same in every scenario: the plan's failing suite, written by the phase itself. */
function redWritesTheSuite(): FauxResponseStep[] {
  return [
    fauxAssistantMessage(
      [fauxToolCall("write", { path: "tests/greet.test.js", content: FAILING_TEST })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Wrote tests/greet.test.js; it fails because greet is missing, as the plan requires."),
  ];
}

/** GREEN writes the implementation. */
function greenResponses(): FauxResponseStep[] {
  return [
    fauxAssistantMessage([fauxToolCall("write", { path: "src/greet.js", content: GREETING_SOURCE })], {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Implemented greet; the suite is green."),
  ];
}

/** GREEN's turn when the suite must be left failing: it answers without touching the worktree. */
function idleGreenResponses(): FauxResponseStep[] {
  return [...redWritesTheSuite(), fauxAssistantMessage("Nothing to change; the implementation is done.")];
}

/** A plan over one worktree, with the evidence suite the test scenario wants. */
function planFor(worktree: string, prove: PlanContent["prove"]): PlanContent {
  return {
    summary: "Add a greeting helper and cover it with a test.",
    steps: [
      { action: "Add greet(name) to src/greet.js", files: ["src/greet.js"] },
      { action: "Assert greet output in tests/greet.test.js", files: ["tests/greet.test.js"] },
    ],
    capture: { command: TEST_COMMAND },
    ...(prove === undefined ? {} : { prove }),
    workspace: worktree,
  };
}

/** One git repository with a `main` checkout and one worktree branch: the shape a plan's workspace has. */
type Repository = {
  /** The main checkout: the branch promotion advances. */
  main: string;
  /** The worktree the phase conversations work in. */
  worktree: string;
  /** The branch checked out in the worktree. */
  branch: string;
};

async function repository(base: string): Promise<Repository> {
  const main = join(base, "repo");
  const worktree = join(base, "worktree");
  await run("git", ["init", "-q", "-b", "main", main]);
  await run("git", ["-C", main, "config", "user.email", "espec@example.test"]);
  await run("git", ["-C", main, "config", "user.name", "espec test"]);
  await run("git", ["-C", main, "config", "commit.gpgsign", "false"]);
  await writeFile(join(main, "README.md"), "espec prove/promote fixture\n");
  await run("git", ["-C", main, "add", "-A"]);
  await run("git", ["-C", main, "commit", "-qm", "initial"]);
  await run("git", ["-C", main, "worktree", "add", "-q", worktree, "-b", "feature"]);
  // The worktree branch starts empty of both the test and the implementation: RED authors the failing suite.
  return { main, worktree, branch: "feature" };
}

/** The commits on a ref, oldest first: the history a promotion may or may not have lengthened. */
async function history(checkout: string, ref: string): Promise<string[]> {
  const { stdout } = await run("git", ["-C", checkout, "rev-list", "--reverse", ref]);
  return stdout.trim().split("\n").filter((line) => line !== "");
}

/** Read one blob from the main checkout's current tree, as the content promotion should have made durable. */
async function atHead(checkout: string, path: string): Promise<string> {
  const { stdout } = await run("git", ["-C", checkout, "show", `HEAD:${path}`]);
  return stdout;
}

/**
 * The real worktree environment, with one correction: `node --test` refuses to run under a child of a test run,
 * because the runner marks its children through `NODE_TEST_CONTEXT`. The plan's real command *is* `node --test`, so
 * each child process gets the process environment minus that marker — otherwise the capture check would see a
 * skipped run instead of a failing suite.
 */
function workspaceEnvironment(path: string): ExecutionEnv {
  const env = new NodeExecutionEnv({ cwd: path });
  const exec = env.exec.bind(env);
  const clean = { ...process.env };
  delete clean.NODE_TEST_CONTEXT;
  const wrapped: ExecutionEnv["exec"] = (command, options, context) =>
    exec(command, { ...options, inheritEnv: false, env: clean }, context);
  return Object.assign(env, { exec: wrapped });
}

/**
 * Open the real machine over a temp repository's worktree. `factory` may wrap the real environment (the idempotency
 * test blocks one command to reach the crash window); without one, the worktree environment above runs.
 */
async function open(
  sessionDir: string,
  responses: readonly FauxResponseStep[],
  factory?: (path: string) => ExecutionEnv,
): Promise<EspecMachine> {
  const faux = fauxProvider();
  faux.setResponses([...responses]);
  const models = createModels();
  models.setProvider(faux.provider);
  return openEspec({
    sessionDir,
    models,
    context: BACKGROUND_CONTEXT,
    agent: { model: FAUX_MODEL },
    environment: (ref) => {
      assert.equal(ref.kind, "worktree", "this host realizes worktree refs only");
      return (factory ?? workspaceEnvironment)(ref.path);
    },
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

/** Every task record of one kind, in creation order. */
async function tasksOfKind(machine: EspecMachine, kind: string) {
  const page = await machine.root.commit((tx) => tx.scanTasks({}, 128), BACKGROUND_CONTEXT);
  return page.items.filter((record) => record.kind === kind);
}

/** Every conversation the session has created. */
async function conversations(machine: EspecMachine): Promise<ConversationRecord[]> {
  const page = await machine.root.commit((tx) => tx.scanConversations({}, 64), BACKGROUND_CONTEXT);
  return [...page.items];
}

/** All entries of one conversation, oldest first: the deliberate test read of the evidence journal. */
async function entriesOf(machine: EspecMachine, conversationId: number) {
  const conversation = await machine.harness.conversation(
    conversationId as ConversationRecord["id"],
    BACKGROUND_CONTEXT,
  );
  assert.ok(conversation, "the conversation should be reachable");
  const page = await conversation.entries({ order: "ascending" }, 400, undefined, BACKGROUND_CONTEXT);
  return [...page.items];
}

/**
 * Drive a machine to the promote gate: commitPlan → start → RED → approve → GREEN → PROVE. Returns the job id and
 * the job's own PROVE conversation, which the checks are attached to.
 */
async function driveToGate(
  machine: EspecMachine,
  planId: string,
  plan: PlanContent,
): Promise<{ jobTaskId: TaskId; redConversation: number; greenConversation: number }> {
  const jobTaskId = await machine.controller.commitPlan(planId, plan);
  await parkedIn(machine.harness, jobTaskId, "plan-gate");
  assert.equal(await machine.controller.start(planId, { by: "test" }), "delivered");
  await parkedIn(machine.harness, jobTaskId, "spec-gate");
  assert.equal(await machine.controller.approve(planId, { approved: true }), "delivered");
  await parkedIn(machine.harness, jobTaskId, "promote-gate");
  const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
  const redConversation = job?.runs.find((entry) => entry.phase === "red")?.conversationId;
  const greenConversation = job?.runs.find((entry) => entry.phase === "green")?.conversationId;
  assert.ok(redConversation !== undefined, "the JobDoc registers RED's conversation");
  assert.ok(greenConversation !== undefined, "the JobDoc registers GREEN's conversation");
  return { jobTaskId, redConversation, greenConversation };
}

async function dispose(machine: EspecMachine | undefined, ...dirs: string[]): Promise<void> {
  await machine?.close();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
}

test("the loop proves with real commands in the worktree and promotes the branch into main", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-prove-promote-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    machine = await open(sessionDir, loopResponses());
    const planId = "plan-promote";
    const plan = planFor(repo.worktree, [{ name: "tests", command: TEST_COMMAND, mode: "failFast" }]);

    const { jobTaskId, redConversation, greenConversation } = await driveToGate(machine, planId, plan);

    // RED authored the suite itself: the audited write is evidence in the phase conversation, and the file is real.
    const redAudit = (await entriesOf(machine, redConversation)).filter(ToolAudit.is);
    assert.deepEqual(
      redAudit.map((entry) => [entry.data.phase, entry.data.tool, entry.data.arguments["path"]]),
      [["red", "write", "tests/greet.test.js"]],
      "the failing suite came from RED's audited write, not from the fixture",
    );
    assert.equal(redAudit[0]?.data.outcome.isError, false);
    assert.equal(await readFile(join(repo.worktree, "tests/greet.test.js"), "utf8"), FAILING_TEST);

    // PROVE ran the plan's command for real, in the worktree, and journaled the outcome before the gate read it.
    const proof = await machine.harness.snapshot(ProofDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(proof?.verdict?.verdict, "passed");
    assert.deepEqual(
      proof?.checks.map((check) => [check.check, check.status, check.exitCode, check.command]),
      [["tests", "passed", 0, TEST_COMMAND]],
      "the ProofDoc holds the check's own evidence, not a summary",
    );

    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "promote-gate");
    assert.deepEqual(job?.proof, {
      verdict: "passed",
      attempt: 1,
      checks: 1,
      doc: "espec.proof",
      at: job?.proof?.at,
    });
    assert.ok((job?.proof?.at ?? 0) > 0, "the receipt is stamped when the supervisor joined the verdict");

    // The check is conversation-owned in GREEN's conversation, which is what resolved the worktree environment.
    const checks = await tasksOfKind(machine, "espec.check.command");
    assert.equal(checks.length, 1, "one plan check means one check task");
    const check = checks[0];
    assert.ok(check);
    assert.equal(check.conversationId, greenConversation);
    assert.equal(check.owner, undefined, "a conversation-owned check is not an ownership-tree child");
    assert.equal(check.state.status === "terminal" ? check.state.outcome.status : undefined, "completed");
    if (check.state.status === "terminal" && check.state.outcome.status === "completed") {
      const result = check.state.outcome.result;
      assert.equal(result.passed, true);
      assert.equal(result.command, TEST_COMMAND);
    }
    // The worktree really holds the work the checks judged, uncommitted: promotion is what commits it.
    assert.equal(await readFile(join(repo.worktree, "src/greet.js"), "utf8"), GREETING_SOURCE);
    assert.equal((await history(repo.main, "main")).length, 1, "nothing reached main before the verb");

    assert.equal(await machine.controller.promote(planId, { by: "test" }), "delivered");
    const settled = await machine.harness.waitForTask(jobTaskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "completed");

    // The receipt names the commit main now holds, and main really contains the promoted content.
    const finished = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(finished?.phase, "terminal");
    assert.equal(finished?.outcome, "proved");
    const promotion = finished?.promotion;
    assert.ok(promotion !== undefined);
    assert.equal(promotion.branch, repo.branch);
    assert.equal(promotion.target, "main");
    assert.equal(promotion.alreadyDone, false);
    const commits = await history(repo.main, "main");
    assert.equal(commits.length, 2, "the fixture's initial commit and one promotion commit holding RED's and GREEN's work");
    assert.equal(commits[1], promotion.commit, "the receipt's commit is the history main now ends with");
    assert.match(
      await atHead(repo.main, "tests/greet.test.js"),
      /greet returns a greeting/,
      "the branch's own history came along with the promotion",
    );
    assert.equal(await atHead(repo.main, "src/greet.js"), GREETING_SOURCE);

    // The effect is the only task that ran outside the job's ownership tree, and it ran in GREEN's conversation.
    const promotions = await tasksOfKind(machine, "espec.promote");
    assert.equal(promotions.length, 1);
    assert.equal(promotions[0]?.conversationId, greenConversation);
    assert.ok((await conversations(machine)).some((record) => record.id === greenConversation));
  } finally {
    await dispose(machine, base);
  }
});

test("a diverged main makes promotion fail closed instead of force-merging", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-promote-diverged-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    machine = await open(sessionDir, loopResponses());
    const planId = "plan-promote-diverged";
    const plan = planFor(repo.worktree, [{ name: "tests", command: TEST_COMMAND }]);
    const { jobTaskId } = await driveToGate(machine, planId, plan);

    // A foreign commit advances main while the job waits at the promotion gate: the worktree branch is no longer a
    // fast-forward of the target.
    await writeFile(join(repo.main, "foreign.txt"), "a commit main made without the job\n");
    await run("git", ["-C", repo.main, "add", "-A"]);
    await run("git", ["-C", repo.main, "commit", "-qm", "foreign advance"]);
    const diverged = await history(repo.main, "main");
    assert.equal(diverged.length, 2, "main holds the fixture commit and the foreign commit");

    assert.equal(await machine.controller.promote(planId, { by: "test" }), "delivered");
    const parked = await parkedIn(machine.harness, jobTaskId, "needs-human");
    assert.equal(parked.state.status, "sleeping");

    // The effect settled its typed failure rather than faulting, and the failure names the refused fast-forward.
    const promotions = await tasksOfKind(machine, "espec.promote");
    assert.equal(promotions.length, 1);
    const effect = promotions[0];
    assert.ok(effect);
    assert.equal(effect.state.status, "terminal");
    assert.equal(effect.state.outcome.status, "failed");
    if (effect.state.outcome.status === "failed") {
      assert.match(effect.state.outcome.error.message, /merge --ff-only/);
      assert.match(effect.state.outcome.error.message, /failed with exit code/);
    }

    // Main is exactly the foreign history: no force merge, no promotion commit, no receipt in the JobDoc.
    assert.deepEqual(await history(repo.main, "main"), diverged, "the diverged target was not rewritten");
    await assert.rejects(
      run("git", ["-C", repo.main, "cat-file", "-e", "HEAD:src/greet.js"]),
      "the worktree's commit never reached main",
    );
    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "needs-human");
    assert.equal(job?.promotion, undefined, "a failed promotion mints no receipt");
    assert.ok(job?.gates.promote !== undefined, "the human's promote decision is still journaled");
    assert.equal(job?.outcome, null);
  } finally {
    await dispose(machine, base);
  }
});

test("a failed proof parks a human with the receipt that references the journaled check outcomes", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-prove-failed-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    machine = await open(sessionDir, idleGreenResponses());
    const planId = "plan-proof-failed";
    const plan = planFor(repo.worktree, [{ name: "tests", command: TEST_COMMAND }]);

    const jobTaskId = await machine.controller.commitPlan(planId, plan);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    await machine.controller.approve(planId, { approved: true });
    const parked = await parkedIn(machine.harness, jobTaskId, "needs-human");
    assert.equal(parked.state.status, "sleeping");

    // The proof is failed evidence, and PROVE still wrote it as the sole writer of ProofDoc.
    const proof = await machine.harness.snapshot(ProofDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(proof?.verdict?.verdict, "failed");
    const failed = proof?.checks[0];
    assert.ok(failed);
    assert.equal(failed.check, "tests");
    assert.equal(failed.status, "failed");
    assert.equal(failed.exitCode, 1, "the real command failed, and the proof keeps its exit status");
    assert.equal(failed.command, TEST_COMMAND);

    // The job never reached the promote gate: it parked, and the receipt points at the evidence.
    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "needs-human");
    assert.equal(job?.outcome, null);
    assert.deepEqual(job?.proof, {
      verdict: "failed",
      attempt: 1,
      checks: 1,
      doc: "espec.proof",
      at: job?.proof?.at,
    });
    assert.equal(job?.gates.promote, undefined, "a failed proof authorises no effect");

    // The referenced outcome is a real journaled task result, not prose in the receipt.
    const checks = await tasksOfKind(machine, "espec.check.command");
    assert.equal(checks.length, 1);
    const record = checks[0];
    assert.ok(record);
    if (record.state.status !== "terminal" || record.state.outcome.status !== "completed") {
      throw new Error("the check should settle a typed outcome");
    }
    assert.equal(record.state.outcome.result.passed, false);
    assert.equal(record.state.outcome.result.exitCode, 1);

    assert.deepEqual(await tasksOfKind(machine, "espec.promote"), [], "no promotion task exists for a failed proof");
    assert.equal((await history(repo.main, "main")).length, 1, "main is untouched");
  } finally {
    await dispose(machine, base);
  }
});

test("a crash between the promotion's effect and its outcome commit never merges twice", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-promote-crash-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;
  let reopened: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    // The command the effect runs after the merge: block on it once, so the test can kill the machine exactly in the
    // window between "the merge happened" and "the outcome was committed" — the window the memo exists for.
    let releaseMergeRead = (): void => undefined;
    const mergeRead = new Promise<void>((resolve) => {
      releaseMergeRead = resolve;
    });
    let mergeReadReached = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      mergeReadReached = resolve;
    });
    let blocked = false;
    const factory = (path: string): ExecutionEnv => {
      const env = workspaceEnvironment(path);
      const exec = env.exec.bind(env);
      const wrapped: ExecutionEnv["exec"] = async (command, options, context) => {
        const text = Array.isArray(command) ? command.join(" ") : command;
        // The checkout git reports is canonicalized (`/private/var/...`), so match by shape: the post-merge head
        // read is the first `rev-parse HEAD` that is not the worktree's own.
        if (!blocked && text.includes("rev-parse HEAD") && !text.includes(repo.worktree)) {
          blocked = true;
          mergeReadReached();
          await mergeRead;
        }
        return exec(command, options, context);
      };
      return Object.assign(env, { exec: wrapped });
    };

    machine = await open(sessionDir, loopResponses(), factory);
    const planId = "plan-promote-crash";
    const plan = planFor(repo.worktree, [{ name: "tests", command: TEST_COMMAND }]);
    const { jobTaskId } = await driveToGate(machine, planId, plan);

    assert.equal(await machine.controller.promote(planId, { by: "test" }), "delivered");
    await reached;

    // The effect landed: main holds the promotion commit while the promote task is still running.
    const landed = await history(repo.main, "main");
    assert.equal(landed.length, 2, "the merge is durable before any outcome is committed");
    assert.equal(await atHead(repo.main, "src/greet.js"), GREETING_SOURCE);
    const jobBefore = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(jobBefore?.phase, "promote", "the job is still waiting on the effect's task");

    // Crash: close seals admission while the promote task is mid-effect, so its outcome commit never happens.
    const closing = machine.close();
    releaseMergeRead();
    await closing;
    machine = undefined;

    // Worktree work that appeared after the crash: a resumed `add -A` would sweep it into a second promotion.
    const postCrash = join(repo.worktree, "post-crash.txt");
    const postCrashContent = "written after the crash, before the resume\n";
    await writeFile(postCrash, postCrashContent);

    // Record every git invocation the resumed process makes, so "verified instead of repeated" is observable.
    const invoked: string[] = [];
    const recording = (path: string): ExecutionEnv => {
      const env = workspaceEnvironment(path);
      const exec = env.exec.bind(env);
      const wrapped: ExecutionEnv["exec"] = (command, options, context) => {
        invoked.push(Array.isArray(command) ? command.join(" ") : command);
        return exec(command, options, context);
      };
      return Object.assign(env, { exec: wrapped });
    };

    reopened = await open(sessionDir, [], recording);
    const settled = await reopened.harness.waitForTask(jobTaskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "completed");

    // The rerun found the intent memo, verified the merge instead of repeating it, and settled from the receipt.
    const finished = await reopened.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(finished?.phase, "terminal");
    assert.equal(finished?.promotion?.alreadyDone, true, "the resumed invocation reported the effect as already done");
    assert.equal(finished?.promotion?.commit, landed[1], "the receipt names the commit the crashed run left behind");
    assert.equal(finished?.promotion?.branch, repo.branch);
    assert.equal(finished?.promotion?.target, "main");

    const after = await history(repo.main, "main");
    assert.deepEqual(after, landed, "one promotion, exactly: the effect was not replayed");
    assert.equal(after.length, 2);

    // The resume observed before acting: only reads reached git, so the post-crash file was never swept and main's
    // history is byte-identical to the crashed run's.
    const mutations = invoked.filter(
      (command) => command.includes(" add ") || command.includes(" commit ") || command.includes(" merge "),
    );
    assert.deepEqual(mutations, [], "the resumed promotion ran no add, commit, or merge");
    assert.equal(await readFile(postCrash, "utf8"), postCrashContent, "the post-crash file was left in place");
    const status = await run("git", ["-C", repo.worktree, "status", "--porcelain", "--", "post-crash.txt"]);
    assert.equal(status.stdout, "?? post-crash.txt\n", "the new file is still untracked and uncommitted");
    await assert.rejects(
      run("git", ["-C", repo.main, "cat-file", "-e", "HEAD:post-crash.txt"]),
      "the promotion's commit cannot contain a file written after the crash",
    );

    const promotions = await tasksOfKind(reopened, "espec.promote");
    assert.equal(promotions.length, 1, "the crash resumed the same task instead of creating a second one");
  } finally {
    await dispose(reopened, base);
    if (machine !== undefined) await machine.close();
  }
});

/**
 * Wait until a task carries the durable abort mark: the moment the cascade reached it, before its invocation ended.
 */
async function untilAbortMarked(machine: EspecMachine, id: TaskId): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const record = await machine.harness.getTask(id, BACKGROUND_CONTEXT);
    if (record?.abortRequested === true) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`task ${String(id)} was never abort-marked`);
}

test("an abort while the promotion effect is mid-command leaves main without the promotion and the job aborted", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-promote-abort-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    // Block the effect's very first git command (`add -A`), before git can stage, commit, or merge anything. The
    // abort then lands while the PromoteTask's invocation is mid-effect, and the command it resumes with runs under
    // an abort-signalled context: NodeExecutionEnv refuses it, so no commit or merge follows.
    let releaseAdd = (): void => undefined;
    const addGate = new Promise<void>((resolve) => {
      releaseAdd = resolve;
    });
    let addReached = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      addReached = resolve;
    });
    let blocked = false;
    const factory = (path: string): ExecutionEnv => {
      const env = workspaceEnvironment(path);
      const exec = env.exec.bind(env);
      const wrapped: ExecutionEnv["exec"] = async (command, options, context) => {
        const text = Array.isArray(command) ? command.join(" ") : command;
        if (!blocked && text.includes(" add -A")) {
          blocked = true;
          addReached();
          await addGate;
        }
        return exec(command, options, context);
      };
      return Object.assign(env, { exec: wrapped });
    };

    machine = await open(sessionDir, loopResponses(), factory);
    const planId = "plan-promote-abort";
    const plan = planFor(repo.worktree, [{ name: "tests", command: TEST_COMMAND }]);
    const { jobTaskId, greenConversation } = await driveToGate(machine, planId, plan);

    assert.equal(await machine.controller.promote(planId, { by: "test" }), "delivered");
    await reached;
    const promotions = await tasksOfKind(machine, "espec.promote");
    const promoteTask = promotions[0];
    assert.ok(promoteTask);
    assert.equal(promoteTask.conversationId, greenConversation, "the effect is conversation-owned in GREEN's");

    // The real controller verb: abort the job while the effect's invocation is still blocked mid-command.
    const aborting = machine.controller.abortJob(planId);
    await untilAbortMarked(machine, promoteTask.id);
    const midEffect = await machine.harness.getTask(promoteTask.id, BACKGROUND_CONTEXT);
    assert.equal(midEffect?.state.status, "running", "the abort mark lands while the effect invocation is live");
    assert.equal((await history(repo.main, "main")).length, 1, "the blocked effect has not touched main");

    releaseAdd();
    await aborting;

    const settled = await machine.harness.waitForTask(jobTaskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "aborted");
    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "terminal");
    assert.equal(job?.outcome, "aborted");
    assert.equal(job?.promotion, undefined, "an aborted job never mints a promotion receipt");

    // The ownership cascade: GREEN's task already completed (its receipt is history, not rewritten), while the
    // conversation-owned PROMOTE task in GREEN's conversation carries the abort the cascade delivered.
    const greenTask = (await tasksOfKind(machine, "espec.green"))[0];
    assert.ok(greenTask);
    assert.equal(greenTask.state.status === "terminal" ? greenTask.state.outcome.status : undefined, "completed");
    const promoteRecord = await machine.harness.waitForTask(promoteTask.id, BACKGROUND_CONTEXT);
    assert.equal(promoteRecord.state.status, "terminal");
    assert.equal(promoteRecord.state.outcome.status, "aborted");

    // The merge window, stated precisely: an abort that lands while the effect is still mid-invocation and before
    // its git mutation runs guarantees main lacks the promotion commit entirely — the resumed command sees the
    // invocation's abort signal and NodeExecutionEnv refuses it, so no commit or merge follows, and the job writes
    // no `promotion` receipt. (If the abort instead races past the mutation, the merge can land, but the job still
    // settles `aborted` and writes no receipt: only a `completed` PromoteTask joined by the supervisor produces
    // one, so a landed merge is never silently read as a proof.)
    const after = await history(repo.main, "main");
    assert.equal(after.length, 1, "no partial promotion: main is exactly the fixture's initial commit");
    assert.equal(await readFile(join(repo.worktree, "src/greet.js"), "utf8"), GREETING_SOURCE, "the work stays uncommitted in the worktree");
  } finally {
    await dispose(machine, base);
  }
});

test("failFast short-circuits its group while allSettled evidence still accumulates", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-prove-modes-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    machine = await open(sessionDir, loopResponses());
    const planId = "plan-modes";
    const plan = planFor(repo.worktree, [
      { name: "lint", command: 'node -e "process.exit(1)"', mode: "failFast" },
      { name: "build", command: 'node -e "process.exit(0)"', mode: "failFast" },
      { name: "tests", command: TEST_COMMAND, mode: "allSettled" },
    ]);

    const jobTaskId = await machine.controller.commitPlan(planId, plan);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    await machine.controller.start(planId, { by: "test" });
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    await machine.controller.approve(planId, { approved: true });
    await parkedIn(machine.harness, jobTaskId, "needs-human");

    const proof = await machine.harness.snapshot(ProofDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(proof?.verdict?.verdict, "failed");
    const byName = new Map((proof?.checks ?? []).map((check) => [check.check, check]));
    assert.equal(byName.get("lint")?.status, "failed", "the fail-fast group's first check ran and failed");
    assert.equal(byName.get("lint")?.exitCode, 1);
    assert.equal(byName.get("build")?.status, "skipped", "the rest of the fail-fast group short-circuited");
    assert.equal(byName.get("build")?.exitCode, undefined, "a skipped check has no exit status: it never ran");
    assert.equal(byName.get("tests")?.status, "passed", "independent evidence accumulates whatever the other group did");
    assert.equal(byName.get("tests")?.exitCode, 0);

    // Short-circuiting is observable in the task tree too: the skipped check was never created.
    const checks = await tasksOfKind(machine, "espec.check.command");
    const created = checks.map((record) => (record.input as { name?: string }).name);
    assert.deepEqual(created, ["lint", "tests"], "PROVE never created the skipped fail-fast check");
    const job = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(job?.phase, "needs-human");
    assert.equal(job?.proof?.checks, 3, "the receipt counts the two journaled outcomes and the skipped name");
    assert.equal((await history(repo.main, "main")).length, 1, "a failed proof authorises no effect");
  } finally {
    await dispose(machine, base);
  }
});

/** A unique PROVE command so the test can fail the first proof and let the retried one pass for real. */
const PROVE_COMMAND = `node -e "require('./src/greet.js'); process.exit(0)"`;

test("a failed proof is retried into a second attempt, then the re-entered promote gate delivers", async () => {
  const base = await mkdtemp(join(tmpdir(), "espec-prove-retry-"));
  const sessionDir = join(base, "session");
  let machine: EspecMachine | undefined;

  try {
    const repo = await repository(base);
    // The first PROVE invocation fails; the retried attempt runs the same real command and passes.
    let proveRuns = 0;
    const factory = (path: string): ExecutionEnv => {
      const env = workspaceEnvironment(path);
      const exec = env.exec.bind(env);
      return Object.assign(env, {
        exec: async (
          command: string | readonly string[],
          options: Parameters<ExecutionEnv["exec"]>[1],
          context: Parameters<ExecutionEnv["exec"]>[2],
        ) => {
          const text = Array.isArray(command) ? command.join(" ") : command;
          if (text === PROVE_COMMAND) {
            proveRuns += 1;
            if (proveRuns === 1) return { ok: true as const, value: { exitCode: 1 } };
          }
          return exec(command, options, context);
        },
      });
    };
    machine = await open(sessionDir, loopResponses(), factory);
    const planId = "plan-prove-retry";
    const plan = planFor(repo.worktree, [{ name: "tests", command: PROVE_COMMAND, mode: "failFast" }]);

    const jobTaskId = await machine.controller.commitPlan(planId, plan);
    await parkedIn(machine.harness, jobTaskId, "plan-gate");
    assert.equal(await machine.controller.start(planId, { by: "test" }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "spec-gate");
    assert.equal(await machine.controller.approve(planId, { approved: true }), "delivered");
    await parkedIn(machine.harness, jobTaskId, "needs-human");

    const failedJob = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(failedJob?.phase, "needs-human", "the failed proof parks the job, it does not advance");
    assert.equal(failedJob?.gates.retry, undefined, "no decision has been made yet");
    assert.equal(failedJob?.proof?.verdict, "failed");
    assert.equal(failedJob?.proof?.attempt, 1);

    // The retry routes PROVE back into the loop: a fresh attempt, real evidence, and the promote gate again.
    assert.equal(await machine.controller.retry(planId, "prove"), "delivered");
    const gate = await parkedIn(machine.harness, jobTaskId, "promote-gate");
    assert.equal(gate.state.status, "sleeping");
    if (gate.state.status === "sleeping") {
      assert.equal(
        gate.state.signals?.[0]?.key,
        planSignalKey(planId),
        "the first promote-gate entry keeps the plan key (the derived entry is 1)",
      );
    }

    const retried = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(retried?.gates.retry?.scope, "prove");
    assert.equal(retried?.gates.retry?.round, 1);
    assert.equal(retried?.attempts.prove, 2, "the routed retry spent a second PROVE attempt");
    assert.equal(retried?.proof?.verdict, "passed", "the re-run's proof replaced the failed receipt");
    assert.equal(retried?.proof?.attempt, 2);
    const proof = await machine.harness.snapshot(ProofDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(proof?.verdict?.verdict, "passed");
    assert.equal(proof?.verdict?.attempt, 2);
    assert.deepEqual(
      proof?.checks.filter((check) => check.attempt === 2).map((check) => [check.status, check.exitCode]),
      [["passed", 0]],
    );

    assert.equal(await machine.controller.promote(planId, { by: "test" }), "delivered");
    const settled = await machine.harness.waitForTask(jobTaskId, BACKGROUND_CONTEXT);
    assert.equal(settled.state.status, "terminal");
    assert.equal(settled.state.outcome.status, "completed");

    const finished = await machine.harness.snapshot(JobDoc, planId, BACKGROUND_CONTEXT);
    assert.equal(finished?.phase, "terminal");
    assert.equal(finished?.outcome, "proved");
    assert.equal(finished?.gates.promote?.entry, 1);
    assert.equal(finished?.gates.promote?.key, planSignalKey(planId));
    assert.ok(finished?.promotion !== undefined, "the one external effect completed");
    assert.equal((await history(repo.main, "main")).length, 2, "the retry still promotes exactly once");
  } finally {
    await dispose(machine, base);
  }
});
