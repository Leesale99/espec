import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { loadConfig, type EspecConfig } from "../src/config.ts";
import { EspecError } from "../src/domain/errors.ts";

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
