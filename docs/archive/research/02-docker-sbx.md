# Docker Sandboxes (`sbx`) — research notes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

Primary sources:

- Local CLI: `sbx v0.54.0`, `sbx <cmd> --help`, `sbx diagnose`, `sbx inspect --format json`
- [Docker Sandboxes usage](https://docs.docker.com/ai/sandboxes/usage/)
- [Isolation layers](https://docs.docker.com/ai/sandboxes/security/isolation/)
- [Security model / trust boundaries](https://docs.docker.com/ai/sandboxes/security/)
- [Default security posture](https://docs.docker.com/ai/sandboxes/security/defaults/)
- [`sbx exec` reference](https://docs.docker.com/reference/cli/sbx/exec/)
- [Git workflows](https://docs.docker.com/ai/sandboxes/workflows/git/)
- [Manage credentials](https://docs.docker.com/ai/sandboxes/configuration/credentials/)
- [Author kits](https://docs.docker.com/ai/sandboxes/customize/author/) and [base images](https://docs.docker.com/ai/sandboxes/customize/author/base-images/)
- [Run sandboxes in CI](https://docs.docker.com/ai/sandboxes/workflows/automation/)
- Docker lifecycle skill: <https://github.com/docker/skills/tree/main/skills/docker-sandboxes-lifecycle>

> v0.55.0 was advertised during research; this document reflects **v0.54.0** behavior. Re-verify after upgrades.

## 1. What `sbx` is

`sbx` is the standalone Docker Sandboxes CLI. It runs each local sandbox in a **microVM** with its own Linux kernel, filesystem, network namespace, and private Docker Engine. It is not the legacy `docker sandbox` plugin and it is not a normal container.

The trust boundary is the microVM. Inside it, the agent has full control, including passwordless `sudo`, package installation, and a private Docker daemon. The host is protected by the VM boundary plus five isolation layers:

| Layer | What it means |
|---|---|
| Hypervisor | Separate kernel per sandbox; no host process/memory visibility. |
| Network | Outbound TCP goes through a host proxy governed by deny-by-default policy; sandboxes cannot talk to each other or the host network directly. |
| Docker Engine | Each sandbox has its own Docker Engine; no host Docker socket. |
| Workspace | Mountless / direct mount / host worktree / clone mode. |
| Credential | Host-side proxy injects auth headers; API key values stay on the host. |

Host → sandbox crossings are explicit: workspace mounts, credentials via proxy, allowed network destinations, shared skills store, MCP gateway. Anything not shared is unreachable.

**Do not treat read-only mounts as confidentiality.** A `:ro` mount is fully readable. Clone mode also mounts the host repository read-only at `/run/sandbox/source`, including untracked files and `.env` files. Only **not mounting** content keeps it away from a sandbox.

## 2. CLI control surface

There is no documented JS SDK; the control surface is the CLI plus JSON output.

| Command | Use in the harness |
|---|---|
| `sbx create AGENT|KIT [PATH...]` | Create a sandbox without attaching. Mounts are fixed at creation. |
| `sbx exec [flags] SANDBOX COMMAND...` | Run a command; starts a stopped sandbox first. Exit status is the command's. 125 = could not run, 127 = missing executable. |
| `sbx cp SRC DST` | Copy one file/dir between host and sandbox; exactly one side is `SANDBOX:PATH`; no sandbox-to-sandbox copy. |
| `sbx ls --format json` | List sandboxes: name, id, agent, status, mounts, cpus, memory, timestamps. |
| `sbx inspect SANDBOX --format json` | Detailed state: id, state, sessions, kits, image digest, mounts (with `read_only`), network policy, secrets names, working dir. Works on stopped sandboxes. |
| `sbx stop SANDBOX...` | Stop without removing; state retained. |
| `sbx rm SANDBOX...` | Delete VM, container filesystem, sandbox state, sandbox-scoped secrets, and the host's `sandbox-<name>` Git remote. Clone-mode commits not fetched are **lost**. |
| `sbx prune` | Remove **stopped** sandboxes (optionally by `--filter until=...`). Never touch running ones. Destructive. |
| `sbx policy ...` | Network allow/deny rules, profiles, approvals, logs, `check`. |
| `sbx secret ...` | Service/custom/registry secrets stored in the host credential store; proxy injection. |
| `sbx template ...` | Save/load a container-image snapshot. Excludes mounts and may capture secrets written into the filesystem. |
| `sbx env ...` | Experimental declarative `sbxenv.yaml` lifecycle. It can run commands on the host with your privileges after approval. |
| `sbx kit ...` | Experimental kit build/pack/sign/push/pull. |
| `sbx skills ...` | Shared agent skills store (cross-sandbox trust boundary); use `--skills=off` to opt out. |
| `sbx mcp ...` | MCP gateway; local stdio MCP servers run on the host, outside the VM. Treat as host-trusted. |
| `sbx tui` | Docker's own sandbox dashboard; not the harness UI. |
| `sbx diagnose` | Installation/daemon/virtualization/storage checks. |

Useful `create`/`run` flags:

- `--name NAME` — stable sandbox identity (2–63 chars; `default` reserved). Use deterministic names.
- `--clone` — create-time only; in-VM clone of the host Git repo; host repo mounted read-only at `/run/sandbox/source`; host gets `sandbox-<name>` remote.
- `PATH[:TARGET][:ro]` — primary workspace plus additional workspaces. Mounts are create-time.
- `--cpus`, `--memory`/`-m` — create-time sizing.
- `--env` / `--env-file` — values baked into the sandbox or session.
- `--publish` — host port mapping.
- `--template`/`-t` — image/template.
- `--kit` — v3 mixin(s).
- `--skills off|readonly|readwrite` — shared skills store.
- `--static-mcp none|...` — fixed MCP set.
- `--detach`/`-d` on `run` — keep running without an attached session.
- `--rm` on `run` — remove after the agent session exits (cannot combine with `--detach`).
- `--no-progress` — suppress progress (scripts).
- `--pull always|missing|never` — image pull policy.

There is no `sbx exec` detach. `sbx exec` sessions run in the foreground and cannot detach. This is why a long-lived `sbx exec -i` bridge (pi-env) is useful: the session itself is the keepalive.

## 3. Lifecycle semantics and measured timings

| Operation | Behavior |
|---|---|
| `sbx create` without attach | Creates the VM, then the sandbox **stops shortly after its last session disconnects**. Files/config persist. |
| `sbx exec` on stopped sandbox | Starts it first, runs the command, then it stops again after sessions end. |
| `sbx run --detach` | Keeps the sandbox running until stopped/removed. |
| Kit with `com.docker.sandbox/long-running@1` | Same as detached, for the sandbox's lifetime. |
| `sbx stop` | Stops; state retained; restart with `sbx run --name` or `sbx exec`. |
| `sbx rm` | Irreversible delete; removes `sandbox-<name>` remote; clone commits lost if not fetched. |
| `sbx prune` | Only stopped sandboxes; destructive; preview with `--dry-run`. |

Measured on this machine (macOS/arm64, v0.54.0):

| Measurement | Result |
|---|---|
| First `sbx create` mountless `shell` (image pull) | ~23.5 s |
| Cached `sbx create` mountless `shell` | ~3.0 s |
| `sbx rm --force` | ~0.3 s |
| `sbx exec` in a warm sandbox (`--version`) | ~0.25 s |
| `sbx exec` after the sandbox auto-stopped | ~1.5 s, with a "sandbox started" message |
| Keepalive | A long-lived `sbx exec -i` session kept the sandbox running; after it closed, the sandbox auto-stopped (observed stopped by the next check a few minutes later) |

Implication: **do not spawn `sbx exec` per file operation.** Start one long-lived bridge per sandbox (see `03-execution-env-and-sandbox-bridge.md`) and treat cold starts as recovery, not normal latency.

## 4. Workspace modes

| Mode | Host exposure | Agent can modify host? | Agent Git access? | Useful for |
|---|---|---|---|---|
| **Mountless** | No host workspace | No | Only if it clones/initializes inside the VM | Strongest simple isolation; PROVE, unattended workers, sanitized copies |
| **Direct mount** | Chosen path, read-write | Yes, immediately | Yes, including `.git` history if the mounted root has `.git` | Main read-only inspection (with a sanitized tree), or trusted single-branch work |
| **Host worktree** | Only the worktree directory | Yes, that directory | **No** — the `.git` pointer cannot resolve outside the mount | GREEN workers when you want host-visible edits but no Git history |
| **Clone mode** | Whole host repo read-only at `/run/sandbox/source`; private in-VM clone | Only the in-VM clone until fetched | Yes, in the clone | Agents that need Git and a separate checkout; **not** a way to hide specs |

Important details:

- **Additional workspaces** are positional paths; `:ro` blocks writes but not reads. A read-only argument may name a single file to hold it out of reach for writes inside an otherwise writable workspace — still readable.
- **Host worktree** is a real `git worktree` on the host. `sbx` mounts only the worktree directory. Git inside the sandbox fails because `.git` is a pointer file to the host repo's worktree metadata, which is not mounted. The docs explicitly list "Mounted host worktree → Agent can use Git: No".
- **Clone mode** is create-time only, requires a primary Git repo path, rejects running from a linked worktree, and rejects a `.git` file rather than a directory. It follows the host's checked-out ref; no branch is created automatically.
- **Clone mode source mount** includes the entire working directory, including untracked files and `.gitignore`d files. `.env` files are readable. It prevents modification, not inspection.
- **Direct mount** also exposes `.git` if the mounted root is a checkout. Agents can read history, hooks, and all branches.
- **Host worktree** still contains whatever files the worktree has. If specs live in the worktree, GREEN can read them (just not via Git). Remove/avoid them or use a separate spec package.
- `.gitignore` rules do not restrict the agent's access to files; they only affect Git tooling.
- The host worktree does not let the agent commit; the host must capture changes. This is a feature for the design: host-side Git is the only Git authority.

## 5. Network policy

- Outbound TCP is **deny-by-default** locally; UDP is off by default; ICMP blocked. DNS goes through the sandbox resolver and is policy-enforced.
- `sbx policy ls` on this machine showed a `default-deny-all` fallback and no broad allow list; `curl https://registry.npmjs.org/` returned **403**.
- Rules support exact hosts, `*.example.com`, `**.example.com`, single-char globs, character classes, optional ports, IPs/CIDRs, HTTP method/path/query constraints.
- Per-sandbox rules: `sbx policy allow network --sandbox NAME host:443`. Global rules apply to all sandboxes; avoid changing global policy from a harness.
- Deny takes precedence over allow. `sbx policy check` evaluates the same authorizer without making a request. `sbx policy log` shows allowed/blocked hosts.
- **Local filesystem policies are not editable through the CLI.** `sbx policy ls --wide` showed filesystem read/write allow-all rules marked "filesystem rules cannot be modified with the CLI". Organization governance can set them, but a local harness cannot rely on them to hide paths.
- Network policy is per sandbox. Design stage-specific allow lists:
  - Main: none by default (read-only inspection).
  - Researcher: web/API hosts.
  - RED/GREEN: package registries, language toolchains, maybe GitHub.
  - PROVE: dependency-install hosts only if the gate must install; ideally a prebuilt image with dependencies and no network.
- Do not grant `**` to “make it work”; it defeats the boundary and makes proof environments non-reproducible.

## 6. Credentials

- `sbx secret set SERVICE` stores a service secret in the OS keychain (or a file fallback on headless Linux). The host proxy injects it into outbound HTTPS requests; the sandbox sees only a sentinel such as `proxy-managed`.
- Scope: global by default or `--sandbox NAME`. Sandbox-scoped secrets take precedence.
- Custom secrets: `sbx secret set-custom --host HOST --env VAR --placeholder ...` for services that don't fit the built-in model. Values are read from stdin; the real value stays on the host.
- Registry credentials: `sbx secret set --registry HOST --password-stdin` for private templates/kits. They are host-only by default.
- Dynamic sources: `--ref` (1Password/AWS Secrets Manager) or `--command` (host command). The command runs on the host; keep helpers outside writable sandbox mounts.
- HTTPS is required for proxy injection. Plain HTTP is forwarded but not credential-substituted.
- Do not mount `.env`, `~/.ssh`, `~/.aws`, `~/.config`, or a home directory. Do not pass API keys via `--env` into a sandbox unless you accept that the agent can read them.
- SSH agent forwarding is on by default: private keys stay on the host, but any sandbox process can ask the forwarded agent to sign. If GREEN must not be able to sign, disable forwarding for that sandbox or use a separate host/agent policy.

## 7. Images, toolchain, and kits

The built-in `shell` agent image is **minimal**. Our probe found no `node`, `npm`, `pnpm`, `git`, `python3`, or `sshd`. Do not assume a project toolchain.

Options:

1. **`docker/sandbox-templates:*`** — older Ubuntu-based templates; most variants include Git, Docker CLI, Node, Python, Go, Java; `claude-code-minimal` is minimal.
2. **`docker.io/sbx/shell-image:latest`** — a development environment without an agent. Docs say it provides common tooling; verify the exact versions for your project.
3. **Custom v3 kit** — a YAML descriptor + Dockerfile. This is the reproducible path.
   - `kind: workload` for an agent environment; `kind: mixin` for tools; `kind: set` to compose.
   - Capabilities: `com.docker.sandbox/sbx@1`, `network-policy@1`, `credential@1`, `agent-context@1`, `lifecycle@1`, `long-running@1`, `resources@1`.
   - Dockerfile `RUN`/`COPY` at build time; lifecycle `install` at sandbox creation; `startup` at every start (must be idempotent); `files` for generated config.
   - Pin kit references by digest for proof reproducibility. `latest` can move to a kit requiring a newer `sbx`.
   - Local kits build at creation; source builds are cached but can be collected after 7 days.
4. **Saved template** (`sbx template save`) — captures the container filesystem, **not** mounts or the Docker store. It can capture secrets written into the image. Prefer kits for reproducibility; use templates for one-off spikes.

For the harness, build one project toolchain image/kit and pin its digest in the project config. Use the same image for RED/GREEN/PROVE unless a stage needs different tools. The proof record should include the image digest and toolchain versions.

## 8. Sandbox identity, reattachment, and cleanup

`sbx inspect --format json` gives enough to reattach safely. Store at least:

```json
{
  "name": "espec-job-<jobId>-green-<attempt>",
  "id": "69908960-...",
  "created_version": "v0.54.0",
  "image_digest": "sha256:...",
  "host_mounts": [{ "host_path": "...", "container_target": "...", "read_only": true }],
  "network_policy": { "scope": "sandbox" },
  "secrets": [{ "name": "github", "source": "uploaded" }]
}
```

Rules:

- Use **deterministic names** derived from project/job/stage/attempt, so a retry can find the existing sandbox.
- On reattach, compare name **and** id and the stored spec hash (image digest, mounts, policy). If it does not match, fail closed and ask a human; never silently create a different sandbox.
- If `sbx inspect` says the sandbox is missing, surface a recoverable error. Do not recreate automatically unless the durable operation record says recreation is safe and the previous outputs were exported.
- `sbx stop` retains state; `sbx rm` is destructive. Never remove a sandbox until commits, logs, proof artifacts, and claims are exported or retained on the host.
- Clone mode: fetch `sandbox-<name>` before removal; `rm` deletes unfetched commits. `sbx rm`/`prune` warn.
- Never let the harness's sandboxes be caught by a user's `sbx prune` without a retention policy. Use a project prefix and an explicit cleanup operation; consider a `long-running` kit if a sandbox must survive session gaps, but still manage stop/remove yourself.
- `sbx stop` does not start a clone-mode remote; `git fetch sandbox-<name>` fails until started.

## 9. What this means for the harness

### SandboxManager responsibilities

- Create a sandbox for a **writable boundary**, not per agent role.
- Compute mounts up front (create-time), with `:ro` only where writes are forbidden.
- Apply per-sandbox network rules before the first command (or at creation via kit capabilities).
- Start/reattach via `sbx exec` (or the pi-env bridge); never use `sbx run` to launch the harness agent.
- Store durable sandbox identity and reconcile on host restart.
- Export outputs and remove explicitly; never rely on `prune`.
- Fail closed: if `sbx`/daemon/auth is unavailable, return an error; do not fall back to host execution.

### Suggested placement

| Sandbox | Mounts | Purpose |
|---|---|---|
| **Main** (persistent, project-scoped) | Sanitized project tree read-only + writable scratch | Read/search/list, planning notes; no project writes, no unrestricted host shell. No `.git` if history/specs are sensitive. |
| **RED** (job-scoped) | Spec package/worktree RW + implementation worktree RO (or sanitized copy) | Author spec; run baseline checks; no implementation writes. |
| **GREEN** (job-scoped) | Implementation worktree RW (no `.git`, no spec package) + scratch | Workers edit files; host captures diffs/commits. |
| **Integration** | Host-side only, or a temporary sandbox with both revisions | Serialized merge into candidate; no protected spec writes. |
| **PROVE** (job-scoped, fresh) | Candidate worktree/checkout RW or RO + spec package RO + artifact dir RW | Run the full gate; no implementation writes to the candidate if avoidable. |

Do not create one sandbox per agent role by default. Create one per writable/trust boundary. Read-only Scout/Researcher work can share a read-only view if permissions allow.

### Create-time constraints

- Mounts cannot be added after creation (for v3 kits, mixins also cannot be added). Recreating loses VM state.
- `--clone` cannot be toggled after creation.
- `--skills` and `--static-mcp` are create-time.
- Plan the full mount layout before `sbx create`.

## 10. Risks and open questions

| Risk / question | Notes |
|---|---|
| CLI output drift | v0.48 changed JSON fields to snake_case and array shapes. Pin `sbx` and assert on known fields; use `--format json`, not table parsing. |
| No official API | The daemon socket exists but is undocumented; do not depend on it. CLI + JSON + long-lived exec is the supported path. |
| Daemon/auth availability | `sbx` needs the daemon and (for some operations) Docker login. Fail closed; `sbx diagnose` is the health check. |
| Cold start / auto-stop | 1.5 s per cold exec; a long-lived bridge avoids it but dies with the host. Decide whether sandboxes may stop between stages. |
| Host worktree Git | No Git in the sandbox; agents lose `git diff/status`. Decide whether to provide a host-side diff tool or a sanitized in-sandbox repo. |
| Spec hiding | Read-only/clone do not hide. A separate spec package or sanitized workspace is required; test it. |
| Toolchain image | Base `shell` is insufficient; build/pin a kit and verify Node/pnpm/git versions. |
| Network policy | Deny-by-default breaks package installs; per-stage allow lists are mandatory. Avoid global `**`. |
| Resource limits | CPU/memory are create-time; disk is managed by sbx. Concurrency must account for host capacity, not just sandbox count. |
| Secrets | Proxy injection only for declared services/custom hosts; no home mounts; SSH agent forwarding is a capability, not a secret store. |
| MCP/skills | Both cross the VM boundary or share host trust; disable in untrusted stages or treat as trusted host integrations. |
| Cloud | Out of scope; local and cloud differ in mounts, policy, and lifecycle. |
