/** Shared tmpdir project fixture and an in-memory CLI output sink. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

import type { EspecConfig } from "../../src/config.ts";

export const VALID_CONFIG: EspecConfig = {
  version: 1,
  specPaths: ["spec/"],
  branch: "main",
  model: "anthropic/claude-sonnet-4-5",
  prompts: {
    red: "prompts/red.md",
    redVerify: "prompts/red-verify.md",
    green: "prompts/green.md",
    plan: "prompts/plan.md",
  },
  checks: {
    red: [["pnpm", "test:red"]],
    prove: [["pnpm", "test"]],
  },
};

export function tempProject(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "espec-phase1-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function writeConfig(dir: string, config: EspecConfig = VALID_CONFIG): void {
  writeFileSync(join(dir, "espec.json"), JSON.stringify(config));
}

export interface OutputSink {
  write(text: string): boolean;
  text(): string;
}

export function outputSink(): OutputSink {
  let buffer = "";
  return {
    write(text: string): boolean {
      buffer += text;
      return true;
    },
    text(): string {
      return buffer;
    },
  };
}
