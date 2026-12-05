/**
 * Check execution against real child processes (MVP.md §4): argv only, no shell,
 * cwd = stage dir, env inherited, one combined log per check, exit codes recorded.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { runChecks } from "../src/execution/checks.ts";
import { tempProject } from "./helpers/project.ts";

const NODE = process.execPath;

/** The stage dir plus the caller-supplied log dir under `.espec/logs/<taskId>/`. */
function fixture(t: Parameters<typeof tempProject>[0]): { stage: string; logs: string } {
  const root = tempProject(t);
  const stage = join(root, ".espec", "work", "task-1");
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, "README.md"), "# stage\n");
  return { stage, logs: join(root, ".espec", "logs", "task-1") };
}

function logText(path: string): string {
  return readFileSync(path, "utf8");
}

test("runChecks records one exit code and one log per argv, without stopping early", async (t) => {
  const { stage, logs } = fixture(t);

  const results = await runChecks(
    stage,
    [
      [NODE, "-e", "process.exit(0)"],
      [NODE, "-e", "process.exit(3)"],
      [NODE, "-e", "console.log('third')"],
    ],
    logs,
  );

  assert.deepEqual(
    results.map((result) => result.exitCode),
    [0, 3, 0],
  );
  assert.deepEqual(
    results.map((result) => result.logPath),
    ["check-1.log", "check-2.log", "check-3.log"].map((name) => join(logs, name)),
  );
  for (const result of results) {
    assert.ok(existsSync(result.logPath), `${result.logPath} exists`);
  }
  assert.equal(logText(results[2]?.logPath ?? ""), "third\n");
  assert.deepEqual(results[1]?.argv, [NODE, "-e", "process.exit(3)"]);
});

test("runChecks combines stdout and stderr in the check log", async (t) => {
  const { stage, logs } = fixture(t);

  const [result] = await runChecks(
    stage,
    [[NODE, "-e", "process.stdout.write('out\\n'); process.stderr.write('err\\n')"]],
    logs,
  );

  assert.equal(result?.exitCode, 0);
  const text = logText(result?.logPath ?? "");
  assert.match(text, /^out$/m);
  assert.match(text, /^err$/m);
});

test("runChecks runs with cwd = stage dir", async (t) => {
  const { stage, logs } = fixture(t);

  const [result] = await runChecks(stage, [[NODE, "-p", "process.cwd()"]], logs);

  assert.equal(result?.exitCode, 0);
  assert.equal(logText(result?.logPath ?? "").trim(), realpathSync(stage));
});

test("runChecks inherits the full environment", async (t) => {
  const { stage, logs } = fixture(t);
  const key = "ESPEC_CHECKS_TEST_VAR";
  const saved = process.env[key];
  process.env[key] = "inherited-ok";
  t.after(() => {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  });

  const [result] = await runChecks(stage, [[NODE, "-p", `process.env.${key}`]], logs);

  assert.equal(result?.exitCode, 0);
  assert.equal(logText(result?.logPath ?? "").trim(), "inherited-ok");
});

test("runChecks spawns argv directly with no shell interpretation", async (t) => {
  const { stage, logs } = fixture(t);

  const [result] = await runChecks(stage, [["echo", "hi", "&&", "echo", "bye"]], logs);

  assert.equal(result?.exitCode, 0);
  assert.equal(logText(result?.logPath ?? "").trim(), "hi && echo bye");
});

test("a spawn error is recorded as 127 and the remaining checks still run", async (t) => {
  const { stage, logs } = fixture(t);

  const results = await runChecks(
    stage,
    [["definitely-not-a-real-command-espec"], [NODE, "-e", "process.exit(0)"]],
    logs,
  );

  assert.deepEqual(
    results.map((result) => result.exitCode),
    [127, 0],
  );
  assert.match(logText(results[0]?.logPath ?? ""), /spawn failed/);
});

test("a signal death is recorded as 128 + signal number", async (t) => {
  const { stage, logs } = fixture(t);

  const [result] = await runChecks(stage, [[NODE, "-e", "process.kill(process.pid, 'SIGTERM')"]], logs);

  assert.equal(result?.exitCode, 128 + 15, "SIGTERM is 15");
});

test("stopOnFailure runs only through the first non-zero exit", async (t) => {
  const { stage, logs } = fixture(t);

  const results = await runChecks(
    stage,
    [
      [NODE, "-e", "process.exit(0)"],
      [NODE, "-e", "process.exit(5)"],
      [NODE, "-e", "process.exit(0)"],
    ],
    logs,
    { stopOnFailure: true },
  );

  assert.deepEqual(
    results.map((result) => result.exitCode),
    [0, 5],
  );
  assert.equal(existsSync(join(logs, "check-3.log")), false);
});
