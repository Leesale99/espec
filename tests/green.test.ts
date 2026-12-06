/**
 * GREEN stage procedure (MVP.md §2, §4, §11): the stage dir carries the
 * baseline without any spec path content, the agent runs there as `green` with
 * the prompt built from `prompts/green.md`, and the result is only the agent
 * output — no checks, no phase. There is no `checks.green` (post-mvp).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { AgentRunContext, PromptContext } from "../src/execution/agent/index.ts";
import { buildGreenPrompt, parseModel } from "../src/execution/agent/index.ts";
import { materializeGreenStage, runGreenAgent, runGreenStage } from "../src/operations/green.ts";
import { tempProject } from "./helpers/project.ts";
import { defaultWorkflowConfig, fakeAgent, initGitProject, type GitProject } from "./helpers/workflow.ts";

interface GreenFixture {
  readonly project: GitProject;
  readonly stageDir: string;
  readonly specPaths: readonly string[];
  readonly promptContext: PromptContext;
}

const GREEN_TEMPLATE = readFileSync(new URL("../prompts/green.md", import.meta.url), "utf8");

function prepareGreen(t: TestContext): GreenFixture {
  const project = initGitProject(t);
  const stageDir = join(tempProject(t), "green");
  const specPaths = defaultWorkflowConfig().specPaths;
  return {
    project,
    stageDir,
    specPaths,
    promptContext: {
      planId: "plan-1",
      rev: 1,
      goal: "implement the example goal",
      body: "body",
      baselineOid: project.baselineOid,
      specPaths,
    },
  };
}

/** `runGreenAgent` only forwards the context; the fake agent never reads it. */
const AGENT_CONTEXT = {} as unknown as AgentRunContext;

test("materializeGreenStage leaves no spec path content in the stage dir", async (t) => {
  const { project, stageDir, specPaths } = prepareGreen(t);

  await materializeGreenStage({
    projectDir: project.dir,
    stageDir,
    baselineOid: project.baselineOid,
    specPaths,
  });

  assert.equal(existsSync(join(stageDir, "spec", "example.md")), false, "spec/example.md must be absent");
  assert.equal(existsSync(join(stageDir, "spec")), false, "the spec path itself must be gone");
  assert.equal(existsSync(join(stageDir, "README.md")), true, "non-spec baseline files must survive");
});

test("runGreenAgent invokes the agent as green in the stage dir with the built prompt", async (t) => {
  const { project, stageDir, specPaths, promptContext } = prepareGreen(t);
  const model = parseModel(defaultWorkflowConfig().model);
  const prompt = buildGreenPrompt(GREEN_TEMPLATE, promptContext, stageDir);

  assert.match(GREEN_TEMPLATE, /\{\{goal\}\}/, "prompts/green.md keeps the goal placeholder");
  assert.match(GREEN_TEMPLATE, /\{\{baselineOid\}\}/, "prompts/green.md keeps the baseline placeholder");
  assert.match(GREEN_TEMPLATE, /\{\{stageDir\}\}/, "prompts/green.md keeps the stage dir placeholder");
  assert.ok(!prompt.includes("{{"), "every placeholder used by prompts/green.md is rendered");
  assert.ok(prompt.includes(promptContext.goal));
  assert.ok(prompt.includes(promptContext.baselineOid));
  assert.ok(prompt.includes(stageDir));

  await materializeGreenStage({
    projectDir: project.dir,
    stageDir,
    baselineOid: project.baselineOid,
    specPaths,
  });

  const agents = fakeAgent(() => "GREEN implemented it");
  const output = await runGreenAgent({
    projectDir: project.dir,
    stageDir,
    baselineOid: project.baselineOid,
    specPaths,
    agent: agents,
    agentContext: AGENT_CONTEXT,
    prompt,
    model,
  });

  assert.equal(output, "GREEN implemented it");
  assert.equal(agents.calls.length, 1);
  const call = agents.calls[0];
  assert.ok(call !== undefined);
  assert.equal(call.role, "green");
  assert.equal(call.cwd, stageDir);
  assert.equal(call.prompt, prompt, "the agent receives the prompt built from prompts/green.md");
  assert.deepEqual(call.model, model);
});

test("runGreenStage returns only the agent output — no checks, no phase", async (t) => {
  const { project, stageDir, specPaths, promptContext } = prepareGreen(t);
  const agents = fakeAgent(() => "GREEN settled");
  const result = await runGreenStage({
    projectDir: project.dir,
    stageDir,
    baselineOid: project.baselineOid,
    specPaths,
    agent: agents,
    agentContext: AGENT_CONTEXT,
    greenPrompt: buildGreenPrompt(GREEN_TEMPLATE, promptContext, stageDir),
    model: parseModel(defaultWorkflowConfig().model),
  });

  assert.deepEqual(result, { agentOutput: "GREEN settled" });
  assert.deepEqual(Object.keys(result), ["agentOutput"], "no checks and no phase on the GREEN result");
  assert.deepEqual(
    agents.calls.map((call) => call.role),
    ["green"],
    "GREEN is one model turn with no checks.green step (post-mvp)",
  );
});

test("a missing baseline OID throws from materialize", async (t) => {
  const { project, stageDir, specPaths } = prepareGreen(t);

  await assert.rejects(
    () =>
      materializeGreenStage({
        projectDir: project.dir,
        stageDir,
        baselineOid: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        specPaths,
      }),
    (error: unknown) => error instanceof Error && /git archive/.test(error.message),
  );
});
