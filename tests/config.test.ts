import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { AGENT_TIMEOUT_MS, CHECK_TIMEOUT_MS, loadConfig, type EspecConfig } from "../src/config.ts";
import { EspecError } from "../src/domain/errors.ts";
import { loadPrompt } from "../src/execution/agent/index.ts";

const VALID: EspecConfig = {
  version: 1,
  specPaths: ["spec/"],
  branch: "main",
  model: "anthropic/claude-sonnet-4-5",
  prompts: {
    red: "prompts/red.md",
    green: "prompts/green.md",
    plan: "prompts/plan.md",
  },
  checks: {
    red: [
      ["pnpm", "install"],
      ["pnpm", "test:red"],
    ],
    prove: [
      ["pnpm", "install", "--frozen-lockfile"],
      ["pnpm", "test"],
      ["pnpm", "build"],
    ],
  },
};

function writeConfig(t: TestContext, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "espec-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = join(dir, "espec.json");
  writeFileSync(filePath, contents);
  return filePath;
}

function assertConfigInvalid(run: () => unknown): void {
  assert.throws(run, (error: unknown) => error instanceof EspecError && error.code === "CONFIG_INVALID");
}

test("a valid config file loads", (t) => {
  const filePath = writeConfig(t, JSON.stringify(VALID));
  assert.deepEqual(loadConfig(filePath), VALID);
});

test("unknown keys are ignored", (t) => {
  const filePath = writeConfig(
    t,
    JSON.stringify({
      ...VALID,
      checks: { ...VALID.checks, green: [["pnpm", "test"]] }, // post-MVP: `checks.green` is not part of the config type
      somethingElse: true,
      prompts: { ...VALID.prompts, redVerify: "prompts/red-verify.md", extra: "prompts/extra.md" },
    }),
  );

  assert.deepEqual(loadConfig(filePath), VALID);
});

test("a config still carrying the post-mvp prompts.redVerify loads fine", (t) => {
  const filePath = writeConfig(
    t,
    JSON.stringify({
      ...VALID,
      prompts: { ...VALID.prompts, redVerify: "prompts/red-verify.md" },
    }),
  );

  assert.deepEqual(loadConfig(filePath), VALID);
});

test("an absent file is CONFIG_INVALID", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "espec-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assertConfigInvalid(() => loadConfig(join(dir, "espec.json")));
});

test("malformed JSON is CONFIG_INVALID", (t) => {
  const filePath = writeConfig(t, '{ "version": 1, ');

  assertConfigInvalid(() => loadConfig(filePath));
});

test("wrong-typed fields are CONFIG_INVALID", async (t) => {
  const cases: Record<string, unknown> = {
    "specPaths is not an array": { ...VALID, specPaths: "spec/" },
    "specPaths has a non-string entry": { ...VALID, specPaths: ["spec/", 42] },
    "branch is not a string": { ...VALID, branch: false },
    "version is not 1": { ...VALID, version: 2 },
    "prompts is not an object": { ...VALID, prompts: "prompts/" },
    "prompts is missing a key": { ...VALID, prompts: { red: "prompts/red.md" } },
    "checks is not an object": { ...VALID, checks: "pnpm test" },
    "checks is missing prove": { ...VALID, checks: { red: VALID.checks.red } },
    "checks.red is not an array": { ...VALID, checks: { ...VALID.checks, red: "pnpm test" } },
    "checks.red has a non-argv entry": {
      ...VALID,
      checks: { ...VALID.checks, red: [["pnpm", "install"], "pnpm test:red"] },
    },
    "checks.prove has an argv with a non-string": {
      ...VALID,
      checks: { ...VALID.checks, prove: [["pnpm", 1]] },
    },
  };

  for (const [name, config] of Object.entries(cases)) {
    await t.test(name, (t) => {
      const filePath = writeConfig(t, JSON.stringify(config));
      assertConfigInvalid(() => loadConfig(filePath));
    });
  }
});

test("timeouts are optional and load as positive integers", (t) => {
  const filePath = writeConfig(
    t,
    JSON.stringify({ ...VALID, timeouts: { checks: 60_000, agent: 120_000 } }),
  );
  assert.deepEqual(loadConfig(filePath), { ...VALID, timeouts: { checks: 60_000, agent: 120_000 } });

  const partial = writeConfig(t, JSON.stringify({ ...VALID, timeouts: { agent: 1 } }));
  assert.deepEqual(loadConfig(partial), { ...VALID, timeouts: { agent: 1 } });

  const absent = writeConfig(t, JSON.stringify(VALID));
  assert.equal("timeouts" in loadConfig(absent), false, "an absent timeouts block is omitted, not defaulted");
});

test("invalid timeouts are CONFIG_INVALID", async (t) => {
  const cases: Record<string, unknown> = {
    "timeouts is not an object": { ...VALID, timeouts: "fast" },
    "timeouts is an array": { ...VALID, timeouts: [] },
    "checks timeout is zero": { ...VALID, timeouts: { checks: 0 } },
    "checks timeout is negative": { ...VALID, timeouts: { checks: -1 } },
    "checks timeout is fractional": { ...VALID, timeouts: { checks: 1.5 } },
    "checks timeout is a string": { ...VALID, timeouts: { checks: "600000" } },
    "agent timeout is null": { ...VALID, timeouts: { agent: null } },
    "agent timeout is a boolean": { ...VALID, timeouts: { agent: true } },
  };

  for (const [name, config] of Object.entries(cases)) {
    await t.test(name, (t) => {
      const filePath = writeConfig(t, JSON.stringify(config));
      assertConfigInvalid(() => loadConfig(filePath));
    });
  }
});

test("the timeout defaults are the documented constants", () => {
  assert.equal(CHECK_TIMEOUT_MS, 600_000);
  assert.equal(AGENT_TIMEOUT_MS, 1_800_000);
});

test("a ref-bearing branch with whitespace, control characters, or a leading - is CONFIG_INVALID", async (t) => {
  const cases: Record<string, unknown> = {
    "branch has a space": { ...VALID, branch: "feat branch" },
    "branch has a tab": { ...VALID, branch: "feat\tbranch" },
    "branch has a newline": { ...VALID, branch: "main\n" },
    "branch has a control character": { ...VALID, branch: "main\u0000" },
    "branch starts with -": { ...VALID, branch: "-delete" },
  };

  for (const [name, config] of Object.entries(cases)) {
    await t.test(name, (t) => {
      const filePath = writeConfig(t, JSON.stringify(config));
      assertConfigInvalid(() => loadConfig(filePath));
    });
  }
});

test("ordinary branch names still load", (t) => {
  for (const branch of ["main", "feature/x", "v1.0", "release-2024"]) {
    const filePath = writeConfig(t, JSON.stringify({ ...VALID, branch }));
    assert.equal(loadConfig(filePath).branch, branch);
  }
});

test("loadPrompt reads a prompt inside the project", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "espec-prompt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "prompts"));
  writeFileSync(join(dir, "prompts", "red.md"), "red prompt\n");

  assert.equal(loadPrompt(dir, "prompts/red.md"), "red prompt\n");
});

test("loadPrompt refuses config-supplied paths outside the project", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "espec-prompt-outside-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  mkdirSync(project);
  writeFileSync(join(base, "secret.md"), "not a prompt\n");
  symlinkSync(join(base, "secret.md"), join(project, "linked.md"));

  const cases: Record<string, string> = {
    "relative escape": "../secret.md",
    "nested escape": "prompts/../../secret.md",
    "absolute path": join(base, "secret.md"),
    "symlink escape": "linked.md",
  };

  for (const [name, path] of Object.entries(cases)) {
    await t.test(name, () => {
      assertConfigInvalid(() => loadPrompt(project, path));
    });
  }
});

test("a missing prompt file is CONFIG_INVALID naming the path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "espec-prompt-missing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.throws(
    () => loadPrompt(dir, "prompts/red.md"),
    (error: unknown) =>
      error instanceof EspecError &&
      error.code === "CONFIG_INVALID" &&
      error.message.includes(join(dir, "prompts", "red.md")),
  );
});
