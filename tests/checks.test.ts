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
  assert.match(logText(results[0]?.logPath ?? ""), /failed to spawn/);
  assert.match(results[0]?.reason ?? "", /^failed to spawn: /);
  assert.equal(results[1]?.reason, undefined, "a normal exit carries no host reason");
});

test("a check past timeoutMs is killed and recorded as failed with a one-line reason", async (t) => {
  const { stage, logs } = fixture(t);
  const argv = [NODE, "-e", "setTimeout(() => {}, 60_000)"];

  const startedAt = Date.now();
  const [result] = await runChecks(stage, [argv], logs, { timeoutMs: 100 });

  assert.ok(Date.now() - startedAt < 10_000, "the child is killed instead of waited on");
  assert.notEqual(result?.exitCode, 0);
  assert.equal(result?.reason, `checks timed out after 100ms: ${argv.join(" ")}`);
  assert.match(logText(result?.logPath ?? ""), /checks timed out after 100ms/);
});

test("aborting kills the running check and starts no further ones", async (t) => {
  const { stage, logs } = fixture(t);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100);
  t.after(() => clearTimeout(timer));

  const results = await runChecks(
    stage,
    [[NODE, "-e", "setTimeout(() => {}, 60_000)"], [NODE, "-e", "process.exit(0)"]],
    logs,
    { signal: controller.signal },
  );

  assert.equal(results.length, 1, "the aborted run spawns no later check");
  assert.notEqual(results[0]?.exitCode, 0);
  assert.match(results[0]?.reason ?? "", /^checks aborted: /);
  assert.equal(existsSync(join(logs, "check-2.log")), false);
});

test("an already-aborted signal spawns nothing and records a failed check", async (t) => {
  const { stage, logs } = fixture(t);
  const controller = new AbortController();
  controller.abort();

  const results = await runChecks(stage, [[NODE, "-e", "process.exit(0)"]], logs, {
    signal: controller.signal,
  });

  assert.equal(results.length, 1);
  assert.notEqual(results[0]?.exitCode, 0);
  assert.match(results[0]?.reason ?? "", /^checks aborted: /);
});

test("an unwritable log is a failed check, not an uncaught stream error", async (t) => {
  const { stage, logs } = fixture(t);
  mkdirSync(logs, { recursive: true });
  // A directory where `check-1.log` must be makes createWriteStream fail (EISDIR).
  mkdirSync(join(logs, "check-1.log"));

  const results = await runChecks(stage, [[NODE, "-e", "setTimeout(() => {}, 60_000)"]], logs, {
    timeoutMs: 5_000,
  });

  assert.equal(results.length, 1);
  assert.notEqual(results[0]?.exitCode, 0);
  assert.match(results[0]?.reason ?? "", /^checks log write failed: .*check-1\.log/);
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
