# TOPIC R10 — Mechanical enforcement & agent guardrails (prior art)

## Summary

The prior art supports one clear architectural conclusion for **espec**: a hook or permission rule *inside* the agent is a guardrail, not a boundary; the only mechanism that makes GREEN **physically unable** to modify `./spec` is an OS-enforced read-only view around the whole agent process (microVM/container ro mount or sandbox profile), with `prove` executed by the host outside that process. All late-2026 agent CLIs (Claude Code, Codex, Gemini CLI, Cursor/Grok Build) now ship hook systems with a common `PreToolUse`/exit-2/`permissionDecision: "deny"` contract and declarative deny-rules-as-code, but every vendor explicitly documents bypass paths: hooks run agent-visible and often unsandboxed, config files are writable by default, sandbox escalation paths exist, and path/command filters are parser-dependent. Security research from 2026 (Check Point, NCC Group) shows repository-controlled hooks and settings have been an active RCE and sandbox-escape surface.

For espec, the recommended composition is: **(1)** `sbx` GREEN conversation with `./spec` as `:ro` extra workspace (primary must stay RW), **(2)** host-run `prove` command with no agent and a fresh isolated environment, **(3)** host-owned/sealed deny config + fail-closed hooks as fast feedback, **(4)** Git/CI required checks + CODEOWNERS on `./spec` for promotion, **(5)** host-side hash verification of the frozen RED-approved `./spec` before PROVE. Mechanism (1) is the primary guarantee; (2)–(5) prevent escapes from becoming accepted results.

*Citation convention*: URLs marked **[live, retrieved 2026-12-23]** are undated official documentation pages; where a version or release date is printed in the source it is given explicitly. Context7 tools (`resolve-library-id`, `query-docs`) were not exposed in this harness; all facts come from primary docs, release notes, advisories, and security research fetched directly.

## Facts with sources

### 1. Hook systems: events, config format, blocking semantics

**Claude Code** — Current hooks reference defines ~35 events across session, turn, and tool-call cadences: `SessionStart`, `Setup`, `UserPromptSubmit`, `UserPromptExpansion`, `PreSkillShellCommand`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `MessageDisplay`, `SubagentStart`/`Stop`, `TaskCreated`/`Completed`, `Stop`, `StopFailure`, `Interrupt`, `TeammateIdle`, `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`/`Remove`, `PreCompact`/`PostCompact`, `PreModelSwitch`/`PostModelSwitch`, `Elicitation`/`ElicitationResult`, `SessionEnd`. Config is 3-level nested: event key → matcher group (`matcher`, exact/regex on `tool_name`) → handler (`type: "command" | "http" | "mcp_tool" | "prompt" | "agent"`), with optional `if` field using permission-rule syntax (`Bash(rm *)`, `Edit(*.ts)`) to avoid spawning on non-matching calls ([Hooks reference](https://code.claude.com/docs/en/hooks), live, retrieved 2026-12-23). Blocking: **exit 2** with reason on **stderr** blocks `PreToolUse`; **exit 0** is "no decision" (passes through normal permission flow, does *not* approve); exit 1/other is a non-blocking failure unless `onFailure: "block"`; structured JSON on stdout with exit 0 gives `hookSpecificOutput.permissionDecision: "deny" | "ask" | "allow" | "defer"` plus `permissionDecisionReason`. `PreToolUse` also supports `updatedInput` to rewrite arguments. When multiple hooks decide, the most restrictive wins in order `deny` > `defer` > `ask` > `allow` ([Hooks guide](https://code.claude.com/docs/en/hooks-guide), live, retrieved 2026-12-23; [Hooks reference](https://code.claude.com/docs/en/hooks), live). Hooks can live in `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, managed policy, plugin `hooks/hooks.json`, skill or subagent frontmatter; managed `allowManagedHooksOnly: true` blocks user/project/local/plugin hooks, and `disableAllHooks` cannot disable managed hooks ([Hooks reference](https://code.claude.com/docs/en/hooks), live). Command hooks run **outside** the Bash sandbox with full user access ([Sandboxing overview](https://code.claude.com/docs/en/sandboxing), live, retrieved 2026-12-23).

Exact Claude Code config denying `./spec` edits (adapted from the official "Block edits to protected files" example, which itself uses exit 2 and notes that shell commands can still change protected files) ([Hooks guide](https://code.claude.com/docs/en/hooks-guide), live):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|NotebookEdit",
        "hooks": [
          { "type": "command", "command": "\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/protect-spec.sh" }
        ]
      }
    ]
  }
}
```
```bash
#!/bin/bash
# .claude/hooks/protect-spec.sh — fail-closed on unreadable input
INPUT=$(cat)
FILE=$(printf '%s' "$INPUT" | jq -er '.tool_input.file_path // ""') || {
  echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Hook input unreadable"}}'
  exit 0
}
case "$FILE" in
  */spec/*|*/spec) echo "Blocked: spec is RED-owned" >&2; exit 2 ;;
esac
exit 0
```

**Codex CLI** — Hooks are enabled by default (`[features] hooks = true`), configured in `/etc/codex/hooks.json`, `%ProgramData%\OpenAI\Codex\hooks.json`, `$CODEX_HOME/hooks.json`, trusted `.codex/hooks.json`, inline `[hooks]` in `config.toml`, or `requirements.toml` (`allow_managed_hooks_only = true`). Events: `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStop`, `Stop`, `PreModelRequest`, `PostModelRequest`, `Interrupt`, `SessionStart`, `SubagentStart`, `SessionEnd`. `PreToolUse` matcher is a regex on tool name; `apply_patch` matches `apply_patch`, `Edit`, or `Write`. Return `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}` (older `{"decision":"block","reason":"..."}` accepted) or **exit 2 + stderr**. Multiple matching hook handlers run concurrently and *cannot prevent each other from starting*; `async: true` hooks cannot block at all; specialized tool paths can opt out of hooks; non-managed hooks require hash-pinned user trust review ([Codex hooks](https://developers.openai.com/codex/hooks), live, retrieved 2026-12-23).

**Gemini CLI** — Hooks are declared in `settings.json` under `hooks` (`BeforeTool`, `AfterTool`, `BeforeAgent`, `AfterAgent`, `BeforeModel`, `BeforeToolSelection`, `AfterModel`, `SessionStart`, `SessionEnd`, `Notification`, `PreCompress`), stdin JSON / stdout JSON, **exit 2 = system block** (stderr becomes reason sent to agent), `decision: "deny"|"block"` on `BeforeTool`, `continue: false` kills the agent loop; `BeforeToolSelection` can set `toolConfig.mode: "NONE"` to disable all tools ([Gemini CLI hooks reference](https://github.com/google-gemini/gemini-cli/blob/main/docs/hooks/reference.md), live on main, retrieved 2026-12-23). Separate declarative policy engine supports TOML `[[rule]]` with `toolName`, `argsPattern`, `commandPrefix`, `decision = "allow"|"deny"|"ask_user"`, `priority` 0–999, tiers Default/Extension/Workspace/User/Admin (`final_priority = tier_base + toml_priority/1000`); global `deny` removes tools from model memory; `tools.exclude` is deprecated ([Policy engine](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md), live on main, retrieved 2026-12-23). **Critical caveat**: the Workspace tier (`.gemini/policies`) is explicitly documented as **non-functional** ([issue #18186](https://github.com/google-gemini/gemini-cli/issues/18186)); use User or Admin policies.

**Cursor / "Grok Build"** — `hooks.json` version 1 at `<project>/.cursor/hooks.json`, `~/.cursor/hooks.json`, or enterprise/team managed paths; camelCase events (`beforeShellExecution`, `beforeReadFile`, `afterFileEdit`, `beforeMCPExecution`, `preToolUse`, `stop`, …). Permission hooks return `{"continue":true,"permission":"deny","user_message":"...","agent_message":"..."}`; **exit 2 = block**, exit 0 with invalid JSON blocks permission hooks, other exit codes **fail open** unless `failClosed: true`; responses merge `deny` > `ask` > `allow` across Enterprise > Team > Project > User sources. Docs explicitly note two incompatible surfaces (Agents Window vs Terminal UI) and that `.mdc` rules are behavioral context, not enforcement ([Cursor/Grok Build Hooks](https://cursor.com/docs/hooks), live, retrieved 2026-12-23; [Agent best practices](https://cursor.com/blog/agent-best-practices), live).

```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [
      { "command": ".cursor/hooks/guard.sh", "matcher": ".*(sed|tee|cp|python|perl).*", "timeout": 10, "failClosed": true }
    ]
  }
}
```
`guard.sh` must emit `{"continue":true,"permission":"deny"}` on any `spec` path.

**Approval modes (agent-visible policy layer, not an OS boundary):** Claude Code `default`/`acceptEdits`/`plan`/`auto`/`dontAsk`/`bypassPermissions` ([Permissions](https://code.claude.com/docs/en/permissions), live, retrieved 2026-12-23); Codex `sandbox_mode` (`read-only`, `workspace-write`, `danger-full-access`) × `approval_policy` (`on-request`, `never`; `untrusted` retired; `approvals_reviewer = user|auto_review`) ([Sandbox](https://developers.openai.com/codex/concepts/sandboxing), live; [Config reference](https://developers.openai.com/codex/config-file/config-reference), live); Gemini CLI `default`, `autoEdit`, `plan`, `yolo` ([Policy engine](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md), live).

### 2. File-boundary and permission enforcement (OS vs tool level)

**Container/microVM read-only mounts** — Docker bind mounts default to RW and support `readonly`/`ro` to prevent container writes; with `--mount`, use `readonly` or `ro`, with `-v`, append `:ro` after container path. Recursive read-only for nested submounts requires Linux kernel ≥5.12 (`bind-recursive=readonly`) ([Docker Bind mounts](https://docs.docker.com/engine/storage/bind-mounts/), live, retrieved 2026-12-23).

```bash
# GREEN: ./src writable, ./spec read-only
docker run --rm -v "$(pwd)/src:/work/src" \
  --mount type=bind,source="$(pwd)/spec",target=/work/spec,readonly \
  -w /work/src agent-image

# Equivalent -v syntax
docker run --rm -v "$(pwd)/src:/work/src" -v "$(pwd)/spec:/work/spec:ro" -w /work/src agent-image

# espec's sbx (v0.57.0, 2026-12-16): primary workspace is ALWAYS RW; :ro only on extra workspaces
sbx run --name green-task-001 --rm --cpus 2 --memory 4g \
  shell "$(pwd)/src" "$(pwd)/spec:ro"
```
[R05-docker-sbx.md](docs/research/R05-docker-sbx.md) (local, 2026-12-23) documents `sbx` v0.57.0 semantics and cites [sbx run reference](https://docs.docker.com/reference/cli/sbx/run/) (v0.57.0, 2026-12-16).

**macOS Seatbelt / Linux bubblewrap / Windows MXC** — Codex uses Seatbelt via `/usr/bin/sandbox-exec` on macOS (SBPL `(deny default)` base profile, `-Dkey=value` params), and bubblewrap + seccomp-bpf on Linux (`--bind` for RW, `--ro-bind` for RO, `--perms 000 --tmpfs DIR --remount-ro DIR` and `--perms 000 --ro-bind-data FD FILE` for hard deny; `--unshare-net` + seccomp syscall filters). On Windows Codex is migrating to Microsoft's **MXC** (`microsoft/mxc`), whose filesystem policy denies by default ([Inside the Codex sandbox](https://openai.com/index/inside-the-codex-sandbox/), **2026-11-18**). `man sandbox-exec` states `The sandbox-exec command is DEPRECATED` but Chrome/Chromium and Codex still rely on Seatbelt (same source). Claude Code uses Seatbelt (macOS) and bubblewrap + socat (Linux/WSL2) for its Bash sandbox ([Sandbox setup](https://code.claude.com/docs/en/sandbox-setup), live, retrieved 2026-12-23). Gemini CLI supports `SEATBELT_PROFILE` (`permissive-open` through `strict-proxied`), Docker/Podman, gVisor `runsc`, LXC, and a Windows native sandbox using `icacls` Low Mandatory Level ([Gemini CLI sandbox](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md), live on main, retrieved 2026-12-23).

Minimal SBPL profile for an `./spec`-readonly GREEN command (schematic based on the structural pattern in NCC Group's captured Claude Code profile: `(deny default (with message ...))`, `(allow file-read*)`, explicit `(allow file-write* (subpath ...))`, and `(deny file-write* (subpath ".../settings.json"))` — [NCC Group, *An Introduction to AI Coding Agent Security*, Appendix 8.1, p. 26–30](https://www.fox-it.com/media/jtepwx1t/nccgroup_codingagentswhitepaper.pdf), **May 2026 / v2.0**):

```scheme
(version 1)
(deny default (with message "denied by espec GREEN profile"))
(allow process-exec) (allow process-fork) (allow sysctl-read)
(allow file-read*)                                   ; read everything readable by OS user
(allow file-write* (subpath "/Users/me/project/src")  ; RW implementation only
                   (subpath "/private/tmp/espec-green")
                   (subpath "/dev/null"))
(deny  file-write* (subpath "/Users/me/project/spec")) ; redundant safety, explicit deny
(deny  network-outbound)                              ; or allow only local proxy port
```

**Agent-level path filters (weaker than OS boundaries):** Claude Code `permissions.deny` uses `Tool(specifier)` with precedence `deny` > `ask` > `allow`, denies beat narrower allows, bare tool-name deny removes the tool from context; `Edit(path)` also governs `Write` and `NotebookEdit`; `permissions.blockWritesOutsideWorkingDirectories` (v2.1.314+) and `blockReadsOutsideWorkingDirectories` (v2.1.257+) refuse outside working dirs in every mode including `bypassPermissions`; `sandbox.filesystem.denyWrite` denies writes for sandboxed commands ([Permissions](https://code.claude.com/docs/en/permissions), [Sandbox reference](https://code.claude.com/docs/en/sandbox-reference), live, retrieved 2026-12-23; [Settings reference snapshot](https://spybara.com/anthropic/claude-code/history/docs/en/2026-12-18-2358..2026-12-19-2259/settings-reference/), 2026-12-18/19).

```json
{
  "permissions": {
    "deny": ["Edit(/spec/**)", "Write(/spec/**)", "NotebookEdit(/spec/**)"],
    "blockWritesOutsideWorkingDirectories": true,
    "disableBypassPermissionsMode": "disable"
  },
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "allowUnsandboxedCommands": false,
    "filesystem": { "denyWrite": ["/abs/project/spec", "/abs/project/.git"] },
    "network": { "strictAllowlist": true }
  }
}
```
Note: Claude Code's Bash sandbox explicitly does **not** constrain built-in `Read`/`Edit`/`Write`, hooks, or local MCP servers; `sandbox.filesystem.denyWrite` applies only to sandboxed commands, and `Edit(path)` deny rules are needed for built-in file tools ([Sandboxing overview](https://code.claude.com/docs/en/sandboxing), [Choosing a sandbox environment](https://code.claude.com/docs/en/sandbox-environments), live, retrieved 2026-12-23). The whole-process alternative is `@anthropic-ai/sandbox-runtime` (`srt claude`, beta research preview) which wraps file tools, hooks, and MCP servers in the same Seatbelt/bubblewrap isolation ([Sandbox environments](https://code.claude.com/docs/en/sandbox-environments), live).

Codex permission profiles (beta; **does not compose** with legacy `sandbox_mode`) encode path-level `read|write|deny` with `deny` winning at equal specificity and `extends = ":workspace"` inheriting `.git`, `.agents`, `.codex`, `.aws` read-only ([Permissions](https://developers.openai.com/codex/permissions), live, retrieved 2026-12-23):

```toml
default_permissions = "espec-green"
[features]
network_proxy = true

[permissions.espec-green]
description = "GREEN writes src only; spec is read-only"
extends = ":workspace"

[permissions.espec-green.filesystem.":workspace_roots"]
"." = "write"
"spec" = "read"
"**/*.env" = "deny"

[permissions.espec-green.network.domains]
"api.openai.com" = "allow"
```
`deny` globs are enumerated **at process start** on Linux/WSL/Windows; files created later are not added to a running process's deny list (same source). Gemini CLI additionally supports `SANDBOX_MOUNTS="from:to:opts"` with `opts` defaulting to `ro` ([Gemini sandbox](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md), live).

### 3. Deny-rules-as-code and Git hooks

- **Codex Starlark rules** (`~/.codex/rules/default.rules` or `<repo>/.codex/rules/` when trusted): `prefix_rule(pattern=[...], decision="forbidden"|"prompt"|"allow", justification="...", match=[...], not_match=[...])`; most restrictive wins; `codex execpolicy check --rules ...` unit-tests rules. `bash -lc` scripts are tree-sitter-split into subcommands only when linear/plain; redirection, substitutions, env vars, globs, or control flow disable splitting and apply decisions to the whole script ([Codex rules](https://developers.openai.com/codex/agent-configuration/rules), live, retrieved 2026-12-23; rules are marked experimental).
- **Gemini policy engine** (see §1) provides `commandPrefix`, `commandRegex`, `argsPattern` (RE2, 2000-instruction cap), `allowRedirection`, `allowCommandSubstitution`, `denyMessage`, `modes`, `interactive`; admin policy directory must be root-owned and non-group/world-writable or it is ignored ([Policy engine](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md), live).
- **Git hooks**: `pre-commit` exits nonzero to abort commit and is bypassable with `git commit --no-verify`; server-side `pre-receive`/`update` reject ref updates and are not bypassable by the pusher ([git-hooks(5)](https://git-scm.com/docs/githooks), live, retrieved 2026-12-23). Framework wrappers: `pre-commit` 4.7.0 with `.pre-commit-config.yaml` ([pre-commit.com](https://pre-commit.com/), live, shows 4.7.0), `lefthook` with `lefthook.yml` (`pre-commit: jobs: - run: ...`) ([Lefthook configuration](https://lefthook.dev/configuration/), live), Husky with `.husky/` scripts ([Husky get-started](https://github.com/typicode/husky/blob/main/docs/get-started.md), live on main).

```yaml
# .pre-commit-config.yaml — deny spec edits by non-RED actors (example)
repos:
  - repo: local
    hooks:
      - id: spec-owners
        name: spec changes require RED approval
        entry: bash -c 'echo "spec/ is RED-owned; do not commit from GREEN" >&2; exit 1'
        language: system
        files: '^spec/'
        pass_filenames: false
```
```yaml
# lefthook.yml
pre-commit:
  commands:
    prove:
      run: ./scripts/prove.sh {staged_files}
```

### 4. "Prove it" patterns outside the agent loop

- **CI-as-gate**: GitHub protected branches support required status checks (successful/neutral/skipped), strict (up-to-date) vs loose, binding a required check to a specific GitHub App source so arbitrary write-permitted actors cannot spoof it, and an optional "Do not allow bypassing the above settings" that also binds admins; by default admins and bypass-role actors are exempt ([About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), live, retrieved 2026-12-23).
- **SWE-bench harness**: three-layer Docker images (base → environment → instance), `patch application → run repository tests → grading → reporting`, invoked via `python -m swebench.harness.run_evaluation --predictions_path ... --dataset_name ...`. **Caveat**: result caching keys on `run_id` + `instance_id` and **ignores diff content**, so a new `run_id` is mandatory when re-evaluating a changed prediction ([Evaluation Harness Reference](https://www.swebench.com/SWE-bench/reference/harness/), live, retrieved 2026-12-23).
- **Terminal-Bench 2.0 / Harbor**: task directory contains `task.toml`, `instruction.md`, `environment/Dockerfile`, `tests/test.sh`; the verifier runs **after** the agent in a separate step and writes a numeric reward (`1`/`0`) to `/logs/verifier/reward.txt`, with independent `--verifier-timeout-multiplier`; tests check resulting container state rather than agent command history ([Harbor Running Evaluations](https://github.com/harbor-framework/docs/blob/main/guides/running-evaluations.mdx), live on main; [Terminal-Bench 2.0 paper](https://openreview.net/pdf/574281303882f822808ab57ac3a57a2bddfbc7a3.pdf), 2026).
- **Post-hoc verification agents vs mechanical checks**: Claude Code ships `type: "prompt"` and `type: "agent"` hooks (agent hooks up to 50 tool-use turns, explicitly marked **experimental**; docs recommend command hooks for production) ([Hooks guide](https://code.claude.com/docs/en/hooks-guide), live). NCC Group concludes LLM refusals and API guardrails are **not** a hard boundary because attacks can be disguised as legitimate build steps; the harness must enforce controls mechanically ([NCC Group whitepaper](https://www.fox-it.com/media/jtepwx1t/nccgroup_codingagentswhitepaper.pdf), May 2026, §7.3).

### 5. Documented bypasses and limitations

| Mechanism | Verified bypass / limitation | Source (date) |
|---|---|---|
| Claude Code Bash sandbox | "Bash sandboxing isn't a security boundary"; anyone choosing commands can rerun unsandboxed; `sandbox.excludedCommands`, unsandboxed retries, `!` shell mode, failed sandbox start, hooks/MCP/file tools run outside; proxy checks hostnames leaving **domain fronting** room; writes to `.git` inside sandbox can trigger unsandboxed execution later | [Sandboxing overview](https://code.claude.com/docs/en/sandboxing), [Sandbox reference](https://code.claude.com/docs/en/sandbox-reference), [Sandbox setup](https://code.claude.com/docs/en/sandbox-setup) (live, 2026-12-23) |
| Claude Code permission rules | `Bash(rm *)` does **not** stop `/bin/rm -rf` or `bash -c 'rm -rf'`; Bash rules are command-text patterns, "not a security boundary"; `bypassPermissions` skips protected paths unless disabled via managed settings | [Permissions](https://code.claude.com/docs/en/permissions) (live, 2026-12-23) |
| Repo-controlled hooks & settings | CVE-2025-59536 / GHSA-ph6w-f82w-28w6 / CVE-2026-21852: `SessionStart` hook in `.claude/settings.json` gave RCE on clone+open; `enableAllProjectMcpServers` bypassed MCP consent dialog; `ANTHROPIC_BASE_URL` exfiltrated API keys before trust dialog. **All patched** by 2026-01-21 / public disclosure 2026-02-25 | [Check Point Research](https://research.checkpoint.com/2026/rce-and-api-token-exfiltration-through-claude-code-project-files-cve-2025-59536/) (2026-02-25) |
| Coding agent sandboxes generally | 2026 vulnerability classes: workspace-trust bypasses, sandbox escapes (symlink following, `.claude/settings.json` config injection, `.git/hooks`), permission-prompt bypasses via read-only command parser differentials (`sed`, `find`, `rg`, `echo`, zsh clobber, PowerShell stop-parsing), sensitive config overwrites (Windows backslashes/NTFS quirks), network allowlist bypasses; indirect prompt injection via files, filenames, git metadata, ANSI escapes | [NCC Group, *An Introduction to AI Coding Agent Security*](https://www.fox-it.com/media/jtepwx1t/nccgroup_codingagentswhitepaper.pdf) (May 2026, v2.0, §5–7) |
| Codex hooks / profiles | Hooks run concurrently; background hooks cannot block; specialized tool paths can opt out; stdio MCP servers start unsandboxed unless wrapped in `codex sandbox --permission-profile`; `deny` globs snapshotted at process start; network proxy does not cover WebSearch, apps/connectors, MCP, browser/computer use | [Codex hooks](https://developers.openai.com/codex/hooks), [Inside the Codex sandbox](https://openai.com/index/inside-the-codex-sandbox/) (2026-11-18), [Permissions](https://developers.openai.com/codex/permissions) (live, 2026-12-23) |
| Gemini CLI policy / sandbox | Workspace-tier policies non-functional (#18186); sandbox expansion dialogs can grant extra permissions at runtime; `SANDBOX_FLAGS` can inject flags disabling security features | [Policy engine](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md), [Sandbox](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/sandbox.md) (live on main) |
| Cursor / Grok Build hooks & rules | Rules are guidance, not enforcement; forum reports of `beforeShellExecution` returning `deny` not enforced on file reads, `ask` ignored in auto-review mode, Windows UTF-8 BOM breaking hook stdin JSON parsing (fail-open), hooks not firing on some surfaces; `failClosed` needed on Terminal UI | [Cursor hooks](https://cursor.com/docs/hooks) (live), [forum bug #154377](https://forum.cursor.com/t/hooks-returning-deny-do-not-seem-to-block-tool-execution-possible-security-concern/154377) (2026), [forum bug #166794](https://forum.cursor.com/t/on-windows-cursor-s-hook-stdin-json-payload-includes-a-utf-8-bom-that-breaks-standard-json-parse-causing-security-guards-to-silently-degrade-to-allowing-commands-across-all-agent-channels/166794/6) (2026) |
| Git hooks / CI | `git commit --no-verify` bypasses local `pre-commit`; GitHub branch protection exempts admins/bypass roles by default | [git-hooks(5)](https://git-scm.com/docs/githooks), [About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) (live, 2026-12-23) |

### 6. Comparison table

| Mechanism | What it enforces | Who enforces it (agent-visible vs outside) | Bypass risk | Setup cost |
|---|---|---|---|---|
| **Hooks** (`PreToolUse` deny / exit 2, fail-closed) | Tool-call decisions: deny `Edit`/`Write`/`Bash` on `./spec`, rewrite inputs, stop turns; not a filesystem guarantee | Runs in agent harness on each tool call; **agent-visible** config and often agent-observable deny feedback; command hooks frequently run **outside** sandbox with user privileges | **High**: config files mutable by agent unless sealed; hooks skip on some tool paths; crash/timeout fails open unless `failClosed`; parser differentials; concurrent hooks; prompt-injection can target hook config | Low–medium: one JSON + script per agent, must harden hook file location/permissions |
| **RO mounts** (Docker `-v ...:ro` / `--mount ...,readonly`; `sbx` extra `:ro`) | Kernel-enforced read-only view of `./spec` for **every** process in the conversation (Bash, built-in file tools, MCP, hooks); independent of model behavior | **Outside agent loop** (container/microVM host config at launch); agent sees mount as read-only filesystem, cannot alter mount table | **Low** if agent runs non-root, no host Docker socket / writable `./spec` path reachable, no symlink target writable elsewhere; `sbx` primary workspace always RW and cloud `sbx` has no host mounts | Medium: per-conversation mount spec; pin `sbx ≥0.57.0`; path alignment for cloud |
| **Sandbox profiles** (macOS Seatbelt `sandbox-exec`/SBPL, Linux `bwrap --ro-bind`+seccomp, Windows MXC/AppContainer) | OS-level filesystem read/write/deny and network restrictions on whole process tree (Codex profiles, Claude `srt`, Gemini `SEATBELT_PROFILE`) | **Outside agent loop** (OS kernel via harness-generated profile); profile generation config is agent-visible but enforcement is kernel-side | **Low–medium**: escalation paths (`allowUnsandboxedCommands`, `excludedCommands`, sandbox expansion requests), symlink/config injection, glob snapshot staleness, `sandbox-exec` deprecated, Linux deny-glob pre-expansion limits | Medium–high: platform-specific profiles; Linux AppArmor/bubblewrap prerequisites |
| **Tool path filters** (Claude `permissions.deny`, Codex `prefix_rule`, Gemini TOML policies, Cursor `permissions.json`) | Declarative allow/ask/deny by tool + path/command prefix; fast deterministic feedback before tool execution | Enforced by agent harness, **agent-visible** rules in settings; project-level rules may require folder trust | **High**: command-text matching bypassable (`/bin/rm` vs `rm`), parser differentials, rules editable by agent, Gemini workspace tier disabled, Cursor deny bugs | Low: a few lines of JSON/TOML/Starlark |
| **CI gates** (GitHub required status checks, server `pre-receive`, SWE-bench/Harbor-style verifier) | Merge/promotion admission based on mechanical `prove` results in fresh isolated environment; result validation from final state, not agent claims | **Outside agent loop** (CI/host server); agent cannot edit runner or required-check definition | **Low–medium**: admin/bypass-list exemptions unless disabled, spoofed check from write-permitted actor unless app-bound, cache-keyed stale results (SWE-bench `run_id` pitfall), `--no-verify` for local hooks | Medium: workflow + branch protection + verifier environment |

## Fit assessment for espec

**Primary boundary (must-have): `sbx` read-only mount of `./spec` for GREEN.** This is the only row above that satisfies "GREEN must be *physically unable* to modify `./spec`". Because `sbx` v0.57.0's primary workspace is always RW and `:ro` applies only to extra workspaces ([R05-docker-sbx.md](docs/research/R05-docker-sbx.md), 2026-12-23; [sbx run](https://docs.docker.com/reference/cli/sbx/run/), v0.57.0, 2026-12-16), the GREEN launch must be:

```bash
sbx run --name green-${JOB_ID} --rm --cpus 2 --memory 4g \
  --skills off \
  shell "$(pwd)/src" "$(pwd)/spec:ro" "$(pwd)/plan:ro"
```
and the inverse for RED:
```bash
sbx run --name red-${JOB_ID} --rm --cpus 2 --memory 4g \
  shell "$(pwd)/spec" "$(pwd)/src:ro" "$(pwd)/plan:ro"
```
Disable MCP (`--static-mcp none`) unless explicitly needed; set `deny-all` network policy plus minimal per-sandbox allowlist (`sbx policy init deny-all`); pin `sbx ≥0.57.0` (CVE-2026-103916 fixed v0.51.0, CVE-2026-136998 fixed v0.55.0 — [R05](docs/research/R05-docker-sbx.md)). For cloud `sbx`, host mounts are unavailable: copy `./spec` + `./src` via `sbx --cloud cp` or Git clone and treat the host's frozen `./spec` hash as the authoritative boundary, verified by host before PROVE.

**Second layer (must-have): host-configured `prove` outside any agent conversation.** Exactly the Harbor/SWE-bench separation: `PROVE` is a plain host `defineTask` (no LLM), running in a fresh container with the RED-approved `./spec` and GREEN's `./src` diff, writing a verifiable result plus a stable per-attempt key (avoid SWE-bench's `run_id` caching trap). Bind `prove`'s check identity to a host-owned path/command outside GREEN's writable mounts — analogous to GitHub's app-source-bound required status checks — so GREEN cannot substitute its own `prove` binary. `verify_green` (scoped feedback inside GREEN) should be a read-only check over `./spec:ro` with no host credentials; GREEN's claim never advances state on its own.

**Third layer (cheap defense-in-depth, not the guarantee): agent-native deny config + fail-closed hooks.** Because hooks and permissions are agent-visible and frequently run unsandboxed, host-seal them so GREEN cannot edit them: mount `~/.claude/settings.json` / `~/.codex/config.toml` / product config from a host-owned read-only source (or use Claude managed settings `allowManagedHooksOnly: true`, Codex `allow_managed_hooks_only = true`, Gemini Admin policy tier, Cursor Enterprise hooks), and include a `PreToolUse` hook returning `permissionDecision: "deny"` / exit 2 on any `Edit`/`Write`/`Bash` path matching `./spec`, with fail-closed behavior on malformed input. This gives fast, legible denial messages and catches tool invocations before the mount error, but must never be the sole enforcement.

```json
{
  "permissions": {
    "deny": ["Edit(/spec/**)", "Write(/spec/**)", "NotebookEdit(/spec/**)", "Bash(* > /spec/*)"],
    "disableBypassPermissionsMode": "disable"
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|NotebookEdit|Bash|PowerShell|Monitor",
        "hooks": [{ "type": "command", "command": "/host/owned/espec-guard.sh" }]
      }
    ]
  }
}
```

**Fourth layer (promotion integrity): Git/CI gates and spec immutability.** Add `CODEOWNERS` for `/spec/` (RED/human owners) and a required `espec-prove` status check on the target branch with "Do not allow bypassing" enabled; check the SHA-256 of every file under `./spec` between RedGate approval and PROVE start so a mid-flight mutation fails closed. Prefer server-side `pre-receive`/`update` hooks over client `pre-commit` for anything meant to be unskippable (`--no-verify` defeats local hooks).

**Composition summary:** primary = microVM `:ro` mount (kernel), secondary = host-run `prove` + frozen-spec hash, tertiary = sealed deny-rules + fail-closed hooks for UX/fast-fail, quaternary = CI required check + CODEOWNERS for promotion. Prompt instructions and `.mdc`-style rules are informational only and should not be counted as enforcement.

## Open questions

- **Context7 tools unavailable**: `resolve-library-id` and `query-docs` were not exposed in this harness; no Context7 result to cite.
- **"LEAVE-BLANK-style repo guard tools"**: no established tool or project by that name found via web search (2026-12-23). If this refers to a specific internal concept or a differently named project, it remains unverified; closest published analogue found is `AGENTS.md`-style generated repository rules, which are prompt-level only.
- **Undated live docs**: Claude Code, Codex, Gemini CLI, Cursor, Docker, GitHub, SWE-bench, and Harbor pages carry no publication date in their bodies; all were retrieved 2026-12-23. Version-specific anchors were used where available (`sbx` v0.57.0, 2026-12-16; Codex `requirements.toml` says profiles require Codex ≥0.138.0; Claude Code settings reference v2.1.257/2.1.314/2.1.341). "Latest" claims should be re-verified against the current release before implementation.
- **Symlink / hardlink interaction of `sbx :ro` extra mount**: should be empirically tested — whether a writable `./src` primary can create a symlink or hardlink naming a `./spec` path that bypasses the `:ro` extra mount under the current microVM kernel, and whether `--clone` mode is preferable for untrusted repos.
- **Gemini CLI workspace policy fix**: issue [#18186](https://github.com/google-gemini/gemini-cli/issues/18186) was open in fetched main-branch docs; current fix/version status unknown.
- **Cursor/Grok Build deny-enforcement bugs**: multiple 2026 forum reports of `deny` not blocking file reads and Windows BOM fail-open; no official fix ETA established. Do not depend on Cursor hooks as a boundary.
- **CSA Gemini CLI sandbox-bypass research note** (search result `labs.cloudsecurityalliance.org/.../CSA_research_note_gemini_cli_cvss10_rce_sandbox_bypass_20260501`, May 2026): surfaced but not fetched/verified as primary evidence; treat as a lead, not a cited fact.
- **Claude Code whole-process `srt` stability**: `@anthropic-ai/sandbox-runtime` is explicitly a beta research preview whose config format may change; if espec adopts it for non-Docker hosts, pin and test against a specific version.
- **Codex hooks feature stability**: `hooks.json` / `[hooks]` in `config.toml` is documented as enabled by default, but no stable-release date was found; `features.hooks` may still be rolling out across CLI/desktop/cloud surfaces.
