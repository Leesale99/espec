# Execution environments over `sbx` — research notes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

Pi Durable's tools (`read`, `write`, `edit`, `bash`, and project hooks) touch files and processes **only** through an `ExecutionEnv`. The harness's security and latency therefore depend on how that interface is implemented over Docker Sandboxes.

Relevant sources:

- [`env/index.d.ts`](../../../node_modules/@earendil-works/pi-durable/dist/env/index.d.ts) — `ExecutionEnv`, `FileSystem`, `Shell`
- [Pi Durable README § Environment](../../../node_modules/@earendil-works/pi-durable/README.md)
- [`@earendil-works/pi-env`](https://www.npmjs.com/package/@earendil-works/pi-env) 1.7.0 (README, `docs/protocol.md`, `docs/semantics.md`, `dist/*.d.ts`)
- [`NodeExecutionEnv`](../../../node_modules/@earendil-works/pi-durable/dist/env/node.d.ts) — the reference semantics

## 1. What `ExecutionEnv` requires

```ts
interface ExecutionEnv extends FileSystem, Shell {}

interface Shell {
  exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>>;
  cleanup(context: Context): Promise<void>;
}
```

`ShellExecOptions` supports `cwd`, `env`, `inheritEnv`, `timeout`, `onOutput` (streamed chunks with `stdout`/`stderr`), spill thresholds, and an output window. A string runs through the environment's shell; an argv array runs the program directly without a shell.

`FileSystem` is much larger than `readFile`/`writeFile`: path resolution (`~`, `file://`, relative to `cwd`), binary and line readers, directory pages, temp files, rename, stat, mkdir/remove, optional file watching, optional `listFiles`, and an `id` that means "equal ids see the same files at the same paths" (one per container/remote host). `NodeExecutionEnv` is the reference; a custom env can be checked with `registerEnvConformance()` from `@earendil-works/pi-durable/testing`.

**Consequence:** a naive "shell out to `sbx exec` for every operation" implementation will be slow and incomplete. `edit`/`write` also serialize changes by `env.id` + path, so the id must be stable per sandbox.

## 2. Options considered

| Option | How it works | Pros | Cons | Verdict |
|---|---|---|---|---|
| **A. CLI per operation** | `sbx exec` for commands; `sbx cp` for reads/writes | Simple, no extra daemon | 0.25 s warm / 1.5 s cold per call; many round trips; poor `edit`/line-reader semantics; no streaming watch | Reject for tool execution; use only for management |
| **B. `pi-env` daemon over `sbx exec -i`** | Copy a small Rust daemon into the sandbox; one long-lived `sbx exec -i SANDBOX /path/pi-env` speaks a framed protocol on stdin/stdout; `RemoteExecutionEnv` implements the full interface | Full `ExecutionEnv`; ~1 ms file ops; streaming exec; one process; keeps sandbox alive; no network listener | Extra binary/deployment; connection lifecycle; protocol version must match | **Recommended** |
| **C. In-sandbox HTTP/SSH server** | Start a server inside the sandbox and connect over a published port or SSH | Familiar transport; could support multiple clients | Network surface, auth, port management, more moving parts; `sbx exec` already gives stdio | Reject for MVP |
| **D. Run the agent inside the sandbox** | Pi or another agent runs wholly inside the VM | Strong whole-process isolation | Duplicates the harness per sandbox; loses host-side durable orchestration; not the design | Not this design |

Option B was validated on this machine (see §7). It matches Pi Durable's architecture: the **harness, storage, model calls, and credentials stay on the host**, while shell/filesystem operations run inside the VM.

## 3. Recommended architecture

```
Host (trusted)
  Harness (Pi Durable, SQLite)
    ├─ Conversation "Main"      ── env ──┐
    ├─ Conversation "RED"       ── env ──┤
    ├─ Conversation "GREEN"     ── env ──┤
    └─ Conversation "Worker 1"  ── env ──┤
                                          │
                              SandboxManager (one Connection per sandbox)
                                          │
                        sbx exec -i SANDBOX /usr/local/bin/pi-env
                                          │
                              pi-env daemon (inside VM, agent user)
                                          │
                              filesystem + processes in the VM
```

### Components

1. **`SandboxManager`** — creates/inspects/stops/removes sandboxes, stores durable identity, deploys the daemon, and owns one `Connection` per sandbox.
2. **`Connection`** — from `@earendil-works/pi-env`; starts the command lazily, appends `serve --token <hex>`, restarts after loss, kills the daemon on `close()`.
3. **`RemoteExecutionEnv`** — implements `ExecutionEnv` on the connection. Create one per conversation (for its `cwd`), sharing the connection. Use `id = "sbx:" + sandbox.id`.
4. **`HarnessOptions.env`** — looks up the conversation's sandbox assignment from a durable doc, ensures the sandbox exists, and returns a `RemoteExecutionEnv`; throws when the sandbox is unavailable. Never return a host `NodeExecutionEnv`.

### Code sketch

```ts
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { HarnessOptions } from "@earendil-works/pi-durable";

const connections = new Map<string, Connection>();

function connectionFor(sandbox: SandboxIdentity): Connection {
  const existing = connections.get(sandbox.id);
  if (existing) return existing;
  const connection = new Connection({
    command: ["sbx", "exec", "-i", sandbox.name, sandbox.daemonPath],
    onLog: (text) => log.debug("pi-env", { sandbox: sandbox.name, text }),
  });
  connections.set(sandbox.id, connection);
  return connection;
}

const env: HarnessOptions["env"] = async ({ conversationId, cwd, read }, ctx) => {
  const assignment = await read.snapshot(ConversationSandbox, conversationId, ctx);
  if (assignment?.sandbox === undefined) throw new Error("no sandbox assigned to conversation");

  const sandbox = await sandboxManager.ensure(assignment.sandbox); // inspect/start, verify identity
  return new RemoteExecutionEnv({
    connection: connectionFor(sandbox),
    id: `sbx:${sandbox.id}`,
    cwd: cwd ?? sandbox.primaryWorkspace,
    // Omit `shellPath` unless the image guarantees it: pi-env falls back to /bin/bash, `which bash`, then sh.
  });
};
```

`HarnessOptions.env` is called at each tool use and may be async. Cache the connection, not the env object; the env object is cheap and carries `cwd`.

### Why not one env per sandbox?

`RemoteExecutionEnv` is per `cwd`/conversation. The `Connection` is per sandbox. Multiple conversations in the same sandbox can share the connection and get separate env objects with the same `id`; this is the intended "one container, many conversation working directories" case.

## 4. Deploying the daemon

`pi-env` ships a daemon for linux/darwin/windows on x64/arm64:

```text
node_modules/@earendil-works/pi-env/bin/
  pi-env-linux-arm64/pi-env
  pi-env-linux-x64/pi-env
  pi-env-darwin-arm64/pi-env
  ...
```

Two deployment strategies:

### A. Bake into the project toolchain kit (preferred)

Install the matching daemon at `/usr/local/bin/pi-env` in the kit image, owned by root, mode `0755`. Pin the `pi-env` version with the harness version. No per-sandbox copy, no `sbx cp` ownership issue, and the binary is part of the image digest.

### B. Copy per sandbox

1. `sbx exec SANDBOX uname -m` → `aarch64` or `x86_64`; map to `linux-arm64`/`linux-x64`.
2. `sbx cp <package>/bin/pi-env-linux-<arch>/pi-env SANDBOX:/home/agent/pi-env`.
3. `sbx cp` preserves the host UID/GID and permissions. Run `sbx exec -u root SANDBOX sh -c 'chown agent:agent /home/agent/pi-env && chmod 755 /home/agent/pi-env'`.
4. Verify `sbx exec SANDBOX /home/agent/pi-env --version` matches.
5. Store the binary hash in the durable sandbox record.

**Observed:** copying then `chmod` as the agent failed with `Operation not permitted`; root `chown`+`chmod` fixed it. Do this explicitly.

`Connection` appends `serve --token <hex>` to the command, so the command array must end at the daemon path:

```ts
new Connection({ command: ["sbx", "exec", "-i", "name", "/usr/local/bin/pi-env"] })
// actual: sbx exec -i name /usr/local/bin/pi-env serve --token <random>
```

The token is generated by the client; the protocol is stdio-only, so there is no listening port to secure.

## 5. Lifecycle and failure handling

| Situation | Detection | Action |
|---|---|---|
| Sandbox missing | `sbx inspect` fails / `sbx ls` has no name | Fail the stage with `infrastructure`; do not create a different sandbox silently. Recover only from the durable operation record. |
| Sandbox stopped | `inspect.state === "stopped"` | `sbx exec` starts it; allow a cold-start timeout (~10–30 s). |
| Daemon binary missing | `exec` 127 or `Connection` start error | Infra error; redeploy from the pinned package/kit. |
| Daemon exits | `Connection` request rejects / `isConnectionLost` | Recreate the connection (new `sbx exec -i`), retry idempotent reads; for mutations, reconcile the operation ID before retrying. |
| Command times out | `ExecutionError.code === "timeout"` | Kill the process group; report `timeout`, never a passing check. |
| Context aborted | `ExecutionError.code === "aborted"` | Stop only that command; the task decides whether to abort. |
| Exit 125 | `sbx` could not run the command | Infra, not a test assertion. |
| Exit 127 | Missing executable inside sandbox | Infra/toolchain, not a test assertion. |
| Output spill | `ShellExecResult.spillPath` | Export the spill file before cleanup; it may contain the full output. |
| Sandbox removed externally | `inspect` not found | Recoverable error; preserve task state; require operator decision. |
| Host service crashes with bridge open | Old `sbx exec`/daemon may survive as an orphaned session | On restart, detect the old daemon (PID file/known path), kill it or stop/start the sandbox before opening a new bridge; never leave two writers to one workspace. |

Pi Durable's `bash` tool returns an error result for a nonzero exit that still carries `{ output, truncated, fullOutputPath, exitCode }`. Project hooks must distinguish **check failed** (assertion) from **environment broken** (infra): inspect exit codes, stderr classification, and the hook adapter's structured result.

### Timeouts

- Per-command timeout from the project check manifest; default conservative (e.g. 10 min for unit, 30 min for E2E, 60 min for mutation).
- A `sbx exec` cold start is not a command timeout; give the connection start its own budget.
- On timeout, kill the process group (`pi-env` does this) and record `status: "timeout"`, never `passed`.

### Retries

- Reads are safe to retry after connection loss.
- Mutations (write/rename/remove/exec) are not; use a durable operation ID/memo and reconcile before retry. The environment can expose an `exec` idempotency wrapper only if the command itself is idempotent.
- A retry must not create a second sandbox, duplicate hook run, or duplicate commit. See the handoff for operation records.

## 6. Keepalive and concurrency

- The long-lived `sbx exec -i` session is also the sandbox keepalive. While it is open, the sandbox stays running; when it closes, the sandbox auto-stops (observed stopped by a later check; the exact idle delay is not documented here).
- One connection per sandbox; `RemoteExecutionEnv` instances per conversation share it.
- The manager should serialize `sbx create/stop/rm/policy` per sandbox and refuse to remove a sandbox while a bridge is active.
- `pi-env` multiplexes requests over the connection; avoid unbounded concurrent huge output streams. Use the `window`/spill options for chatty commands.
- `edit`/`write` serialize by `env.id` and path across env instances, so two conversations in one sandbox cannot race the same file through Durable tools. Raw `bash` can still race; isolate concurrent writers in separate sandboxes/worktrees.

## 7. Validated spike

Environment: macOS/arm64 host, `sbx` v0.54.0, Linux/arm64 sandbox, `pi-env` 1.7.0.

```ts
const connection = new Connection({
  command: ["sbx", "exec", "-i", "espec-research", "/home/agent/pi-env"],
});
const info = await connection.info();
// { os: "linux", arch: "aarch64", home: "/home/agent", features: ["listFiles", "process"] }

const env = new RemoteExecutionEnv({ connection, id: "sbx:espec-research", cwd: "/home/agent/workspace" });
await env.writeFile("hello.txt", "hi from pi-env\n", ctx);
await env.readTextFile("hello.txt", ctx);
await env.listFiles(".", undefined, ctx);
```

Results:

- `Connection.info()` worked through `sbx exec -i`.
- 20 sequential text reads: **~20 ms total**.
- `exec(["sh","-c","echo out; echo err >&2; exit 3"])` streamed stdout/stderr separately and returned exit code 3.
- `connection.close()` ended the daemon/exec session; the sandbox stopped after the session ended.
- The base `shell` image had no Node/git; only the bridge binary was copied in.

## 8. Security properties

- The daemon runs as the sandbox `agent` user inside the VM. It cannot exceed the sandbox boundary (though the agent has `sudo` inside).
- Stdio only: no listening port, no network policy change.
- Random per-connection token; `sbx exec` stdin/stdout is the transport.
- Command argv arrays avoid shell interpolation; string commands go through the sandbox shell exactly as Durable expects.
- Environment variables passed to commands are explicit; do not inherit host secrets into the sandbox. Use `sbx secret` for service credentials.
- Verify the daemon binary hash/version; a project-writable binary would let GREEN tamper with the harness's own tool execution.
- `ExecutionEnv.id` must be per sandbox; equal ids across different containers would be a correctness and safety bug.

## 9. Testing the adapter

- Unit tests: fake `ExecutionEnv` (or `MemoryStorage` + a temp `NodeExecutionEnv`) for task logic.
- Conformance: `registerEnvConformance()` from `@earendil-works/pi-durable/testing` against `RemoteExecutionEnv`.
- Integration: create an ephemeral sandbox, deploy the daemon, run a small conformance subset, then remove. Keep this out of the default unit suite.
- Failure tests: stop the sandbox mid-command, remove it, kill the daemon, fill the output spill, abort a command, run a missing executable.
- Restart test: close the host Harness while a task sleeps; reopen; ensure the bridge is recreated only when the task runs again.

## 10. Open questions

1. Bake `pi-env` into the toolchain kit or copy per sandbox? Recommendation: bake it, pin the hash.
2. Should the bridge stay open for the whole job, the whole stage, or only while a task runs? It keeps the sandbox alive; a stage-scoped lifetime is the simplest.
3. How to expose `git diff/status` to GREEN workers that have no `.git`? A host-side read-only tool or a sanitized in-sandbox repo (see `04-workspace-isolation-and-proof.md`).
4. What is the command timeout/termination policy per check? Project manifest.
5. How to reconcile a mutation whose connection dropped after the sandbox executed it? Durable operation record + command idempotency or a read-after-failure check.
